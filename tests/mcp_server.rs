//! MCP 端点的端到端冒烟测试: 真的起一个 axum 服务, 用 HTTP 打
//! `initialize` / `tools/list` / `tools/call` —— 路由与请求体解析只有客户端连上来才暴露。
//!
//! 只跑不联网的用例; 真站点抓取属于集成环境的事, 不能塞进 `cargo test`。

use serde_json::{json, Value};

use reader_rust::app::{bootstrap, config::AppConfig};
use reader_rust::mcp::{McpOptions, McpServer};

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("reader-mcp-it-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[tokio::test]
async fn http_endpoint_speaks_mcp() {
    let dir = temp_dir("http");
    let cfg = AppConfig {
        database_url: dir.join("reader.db").to_string_lossy().into_owned(),
        storage_dir: dir.join("storage").to_string_lossy().into_owned(),
        assets_dir: dir.join("storage/assets").to_string_lossy().into_owned(),
        ..AppConfig::default()
    };
    let state = bootstrap::build_state(&cfg).await.expect("初始化 AppState");

    // 端口 0: 交给系统分配, 不和本机其它服务抢 1123。
    let server = McpServer::start(state, McpOptions { port: 0 })
        .await
        .expect("启动 MCP 服务");
    let url = format!("http://{}/mcp", server.addr);
    let http = reqwest::Client::new();

    // 1. 不做鉴权: 裸请求直接可用。边界是"只监听回环", 见 docs/mcp.md。
    let anonymous = http
        .post(&url)
        .json(&json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}))
        .send()
        .await
        .expect("请求未发出");
    assert_eq!(anonymous.status(), 200);

    // 2. initialize: 回显客户端版本, 声明 tools 能力。
    let init = http
        .post(&url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "0"}
            }
        }))
        .send()
        .await
        .expect("请求未发出");
    assert_eq!(init.status(), 200);
    let body: Value = init.json().await.expect("initialize 必须回 JSON");
    assert_eq!(body["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(body["result"]["serverInfo"]["name"], "reader-mcp");
    assert_eq!(body["result"]["capabilities"]["tools"]["listChanged"], false);

    // 3. 通知: 202 + 空体, 不能因为"没有 id"被当成解析失败。
    let notified = http
        .post(&url)
        .json(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .send()
        .await
        .expect("请求未发出");
    assert_eq!(notified.status(), 202);

    // 4. tools/list: 四个只读 + 一个写, 每个都带 schema。
    let listed = http
        .post(&url)
        .json(&json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}))
        .send()
        .await
        .expect("请求未发出");
    let body: Value = listed.json().await.expect("tools/list 必须回 JSON");
    let tools = body["result"]["tools"].as_array().expect("tools 必须是数组");
    assert_eq!(tools.len(), 5);
    let names: Vec<&str> = tools
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert_eq!(
        names,
        vec![
            "list_book_sources",
            "get_book_source",
            "debug_source_step",
            "test_book_source",
            "save_book_source"
        ]
    );

    // 5. 真正跑一次工具: 空库应当返回 total = 0, 而不是报错。
    let called = http
        .post(&url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "list_book_sources", "arguments": {}}
        }))
        .send()
        .await
        .expect("请求未发出");
    let body: Value = called.json().await.expect("tools/call 必须回 JSON");
    assert_eq!(body["result"]["isError"], false);
    assert_eq!(body["result"]["structuredContent"]["total"], 0);

    // 6. 缺书的参数: 走 isError, 而不是协议错误。
    let failed = http
        .post(&url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "debug_source_step", "arguments": {"step": "search"}}
        }))
        .send()
        .await
        .expect("请求未发出");
    let body: Value = failed.json().await.expect("tools/call 必须回 JSON");
    assert_eq!(body["result"]["isError"], true);
    assert!(body["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("bookSourceUrl"));

    // 7. 写工具没有 confirm 时只能预演: 空库里连"新建"都要 allowCreate 才动。
    let draft = json!({
        "bookSourceName": "示例源",
        "bookSourceUrl": "https://example.test",
        "searchUrl": "/old-search.html?q={{key}}",
        "ruleSearch": {"bookList": "div.item", "name": "dt a@text", "bookUrl": "dt a@href"},
    });
    let preview = call_tool(
        &http,
        &url,
        "save_book_source",
        json!({"bookSource": draft.clone(), "confirm": false}),
    )
    .await;
    assert_eq!(preview["isError"], false);
    assert_eq!(preview["structuredContent"]["applied"], false, "预演不能写库");
    assert_eq!(preview["structuredContent"]["created"], false, "默认不新建");
    // 预演过后库仍然为空 —— 这是"两段式"的核心承诺。
    let listed_again = call_tool(&http, &url, "list_book_sources", json!({})).await;
    assert_eq!(listed_again["structuredContent"]["total"], 0);

    // 8. 显式 allowCreate + confirm 才落库。
    let created = call_tool(
        &http,
        &url,
        "save_book_source",
        json!({"bookSource": draft.clone(), "allowCreate": true, "confirm": true}),
    )
    .await;
    assert_eq!(created["structuredContent"]["applied"], true);
    assert_eq!(created["structuredContent"]["created"], true);

    // 9. 读回来: get_book_source 必须能拿到刚写进去的规则。
    let fetched = call_tool(
        &http,
        &url,
        "get_book_source",
        json!({"bookSourceUrl": "https://example.test"}),
    )
    .await;
    assert_eq!(fetched["isError"], false);
    assert_eq!(
        fetched["structuredContent"]["bookSource"]["searchUrl"],
        "/old-search.html?q={{key}}"
    );

    // 10. 改一个字段再存: diff 里只该有那一行。
    let mut patched = draft.clone();
    patched["searchUrl"] = json!("/new-search.html?q={{key}}");
    let updated = call_tool(
        &http,
        &url,
        "save_book_source",
        json!({"bookSource": patched, "confirm": true}),
    )
    .await;
    let payload = &updated["structuredContent"];
    assert_eq!(payload["applied"], true);
    assert_eq!(payload["created"], false);
    assert_eq!(payload["changedFields"], 1, "只改了一个字段");
    assert_eq!(payload["diff"][0]["field"], "searchUrl");

    // 11. omit 参数不参与回写校验, 但要如实报告省略了哪些字段。
    let omitted = call_tool(
        &http,
        &url,
        "get_book_source",
        json!({"bookSourceUrl": "https://example.test", "omit": ["jsLib"]}),
    )
    .await;
    assert_eq!(omitted["structuredContent"]["omitted"], json!(["jsLib"]));
    assert!(omitted["structuredContent"]["bookSource"].get("jsLib").is_none());

    server.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

/// 打一次 `tools/call`, 返回完整的 result 对象(`isError` / `content` / `structuredContent` 都在里面)。
async fn call_tool(client: &reqwest::Client, url: &str, name: &str, args: Value) -> Value {
    let response = client
        .post(url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {"name": name, "arguments": args}
        }))
        .send()
        .await
        .expect("请求未发出");
    let body: Value = response.json().await.expect("tools/call 必须回 JSON");
    body["result"].clone()
}
