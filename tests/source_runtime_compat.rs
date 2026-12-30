use axum::{http::{header, HeaderMap}, routing::get, Router};
use base64::Engine as _;
use reader_rust::{
    crawler::{fetcher::{fetch_with_client, RequestSpec}, http_client::HttpClient},
    model::book_source::{book_source_from_value, BookSource},
    parser::{js::{eval_js, with_book_context, with_book_url, with_source, JsBookContext}, rule_engine::RuleEngine},
    service::book_service::BookService, storage::cache::file_cache::FileCache,
};
use serde_json::json;
use std::path::Path;

fn service(root: &Path) -> BookService {
    BookService::new(HttpClient::new(5, None).unwrap(), RuleEngine::new().unwrap(), FileCache::new(root.join("cache")), root.to_str().unwrap())
}

#[test]
fn java_dependencies_exist_during_library_initialization_and_stay_stable() {
    let source = BookSource {
        book_source_url: "https://java-library.test".into(),
        js_lib: Some("var JB=Packages.java.math.BigInteger; var MASK=new JB('18446744073709551615'); var EMPTY=new Packages.java.lang.String('').getBytes(); function mask(v){return new JB(v).and(MASK).toString(16)}".into()),
        ..Default::default()
    };
    for _ in 0..2 {
        let result = with_source(&source, || eval_js("JSON.stringify([mask('-1'), new Packages.java.math.BigInteger('1') instanceof JB, Packages.java.util.Arrays.copyOf(EMPTY,3)])", "", "")).unwrap();
        assert_eq!(result, r#"["ffffffffffffffff",true,[0,0,0]]"#);
    }
}

#[test]
fn java_bytes_digest_cipher_and_streams_match_known_values() {
    let result = eval_js(r#"
        const J=Packages.java, C=Packages.javax.crypto;
        const key=new J.lang.String('0123456789abcdef01234567').getBytes('UTF-8');
        const cipher=C.Cipher.getInstance('AES/ECB/PKCS5Padding');
        cipher.init(1,new C.spec.SecretKeySpec(key,'AES'));
        const encrypted=cipher.doFinal(new J.lang.String('abc').getBytes());
        const digest=J.security.MessageDigest.getInstance('SHA-256').digest(new J.lang.String('abc').getBytes());
        function hex(bytes){return bytes.map(function(b){return ('0'+(b&255).toString(16)).slice(-2)}).join('')}
        JSON.stringify([hex(encrypted),hex(digest),String(new J.lang.String([-42,-48,-50,-60],'GBK'))]);
    "#, "", "").unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&result).unwrap(), json!([
        "377f35478afd40126bdcb4d5f9be9ee6",
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "中文"
    ]));
    // A second evaluation may declare the same lexical names.
    assert_eq!(eval_js("const J=Packages.java; String(new J.lang.String('继续'))", "", "").unwrap(), "继续");
    let gz = [31,139,8,0,0,0,0,0,2,3,203,72,205,201,201,7,0,134,166,16,54,5,0,0,0];
    let code = format!(r#"var J=Packages.java; var stream=new J.util.zip.GZIPInputStream(new J.io.ByteArrayInputStream({})); var out=new J.io.ByteArrayOutputStream(); var b=[0,0]; var n; while((n=stream.read(b))>0) out.write(b,0,n); String(new J.lang.String(out.toByteArray(),'UTF-8'))"#, json!(gz));
    assert_eq!(eval_js(&code, "", "").unwrap(), "hello");
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn script_and_native_requests_share_cookies_and_response_decoding() {
    let router = Router::new()
        .route("/prime", get(|| async { ([(header::SET_COOKIE,"session=ready; Path=/")], "ok") }))
        .route("/search", get(|headers: HeaderMap| async move {
            if headers.get(header::COOKIE).and_then(|v|v.to_str().ok()).unwrap_or("").contains("session=ready") {
                "<div class='item'><a href='/book'>示例书</a></div>"
            } else { "<p>请登录</p>" }
        }))
        .route("/gbk", get(|| async { ([(header::CONTENT_TYPE,"text/plain; charset=gbk")], vec![0xd6u8,0xd0,0xce,0xc4]) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let root = std::env::temp_dir().join(format!("reader-runtime-{}", uuid::Uuid::new_v4()));
    let svc = service(&root);
    let source = book_source_from_value(json!({
        "bookSourceUrl":base,"bookSourceName":"Session",
        "searchUrl":"@js:cookie.removeCookie(baseUrl); java.ajax(baseUrl+'/prime'); baseUrl+'/search'",
        "ruleSearch":{"bookList":".item","name":"a@text","bookUrl":"a@href"}
    })).unwrap();
    let books = svc.search_book("default", &source, "示例", 1).await.unwrap();
    assert_eq!(books.len(),1);
    let cookie = svc.source_scope("default", &source, || eval_js("cookie.getCookie(baseUrl)", "", &base)).unwrap().unwrap();
    assert!(cookie.contains("session=ready"));
    let text = svc.source_scope("default", &source, || eval_js("java.ajax(baseUrl+'/gbk')", "", &base)).unwrap().unwrap();
    assert_eq!(text,"中文");
    let other = BookSource { book_source_url:format!("{base}/other"), ..source.clone() };
    let cookie = svc.source_scope("default", &other, || eval_js("cookie.getCookie(baseUrl)", "", &base)).unwrap().unwrap();
    assert!(cookie.contains("session=ready"));
    drop(svc);
    let restored = service(&root);
    let cookie = restored.source_scope("default", &source, || eval_js("cookie.getCookie(baseUrl)", "", &base)).unwrap().unwrap();
    assert!(cookie.contains("session=ready"));
    restored.clear_source_cookie("default", &base).await;
    let cookie = restored.source_scope("default", &source, || eval_js("cookie.getCookie(baseUrl)", "", &base)).unwrap().unwrap();
    assert!(cookie.is_empty());
    let cookie = restored.source_scope("default", &other, || eval_js("cookie.getCookie(baseUrl)", "", &base)).unwrap().unwrap();
    assert!(cookie.is_empty());
    server.abort();
}

#[tokio::test]
async fn data_urls_obey_binary_response_options() {
    let client=HttpClient::new(5,None).unwrap().client();
    let response=fetch_with_client(&client,RequestSpec {url:"data:text/plain;base64,5Lit5paH".into(),..Default::default()}).await.unwrap();
    assert_eq!(response.body,"中文");
    let response=fetch_with_client(&client,RequestSpec {url:"data:application/octet-stream;base64,AP8=".into(),response_type:Some("1".into()),..Default::default()}).await.unwrap();
    assert_eq!(response.body,"00ff");
    assert_eq!(eval_js("java.ajax('data:application/json,{\"value\":1}')", "", "").unwrap(), r#"{"value":1}"#);
}

/// base64 载荷中的空白应被忽略。
#[tokio::test]
async fn data_url_base64_payload_ignores_whitespace() {
    let client=HttpClient::new(5,None).unwrap().client();
    let encoded=base64::engine::general_purpose::STANDARD.encode("<h1>更新书源</h1>");
    // 逗号后带空格。
    let response=fetch_with_client(&client,RequestSpec {url:format!("data:text/html;charset=utf-8;base64, {encoded}"),..Default::default()}).await.unwrap();
    assert_eq!(response.body,"<h1>更新书源</h1>");
    assert_eq!(response.content_type.as_deref(),Some("text/html;charset=utf-8"));
    // 折行写 / 缺省补位
    let unpadded=encoded.trim_end_matches('=');
    let wrapped=format!("{}\n  {}", &unpadded[..4], &unpadded[4..]);
    let response=fetch_with_client(&client,RequestSpec {url:format!("data:text/plain;base64,\n  {wrapped}"),..Default::default()}).await.unwrap();
    assert_eq!(response.body,"<h1>更新书源</h1>");
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn keyword_and_page_are_bound_in_background_search_parsing() {
    let root=std::env::temp_dir().join(format!("reader-search-context-{}",uuid::Uuid::new_v4()));
    let svc=service(&root);
    let source=book_source_from_value(json!({
        "bookSourceUrl":"https://search-context.test", "bookSourceName":"Search bindings",
        "searchUrl":"data:text/plain,fixture",
        "ruleSearch":{"bookList":"@js:[{name:key,author:String(page),url:'https://search-context.test/book'}]", "name":"$.name", "author":"$.author", "bookUrl":"$.url"}
    })).unwrap();
    let books=svc.search_book("default",&source,"示例查询",3).await.unwrap();
    assert_eq!(books[0].name,"示例查询");
    assert_eq!(books[0].author,"3");
    let debug=svc.debug_source_step("default",&source,"search","调试查询","","").await.unwrap();
    assert_eq!(debug.result[0]["name"],"调试查询");
}

#[tokio::test]
async fn offline_cache_keeps_libraries_required_to_decode_chapters() {
    let root=std::env::temp_dir().join(format!("reader-cache-library-{}",uuid::Uuid::new_v4()));
    let svc=service(&root);
    let source=book_source_from_value(json!({
        "bookSourceUrl":"https://cache-library.test", "bookSourceName":"Required library",
        "jsLib":"function decodeChapter(){return '解码后的正文'}",
        "ruleContent":{"content":"@js:decodeChapter()"}
    })).unwrap();
    let content=svc.get_content_with_stage("default","https://cache-library.test/book",&source,"data:text/plain,fixture",None,None).await.unwrap();
    assert_eq!(content,"解码后的正文");
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn script_requests_observe_the_source_request_interval() {
    let starts=std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded=starts.clone();
    let router=Router::new().route("/",get(move || {
        recorded.lock().unwrap().push(std::time::Instant::now());
        async { "ok" }
    }));
    let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base=format!("http://{}",listener.local_addr().unwrap());
    let server=tokio::spawn(async move {axum::serve(listener,router).await.unwrap()});
    let source=BookSource {book_source_url:base.clone(),concurrent_rate:Some("70".into()),..Default::default()};
    let root=std::env::temp_dir().join(format!("reader-script-rate-{}",uuid::Uuid::new_v4()));
    let svc=service(&root);
    svc.source_scope("default",&source,||eval_js("java.ajax(baseUrl); java.ajax(baseUrl)","",&base)).unwrap().unwrap();
    let starts=starts.lock().unwrap();
    assert_eq!(starts.len(),2);
    assert!(starts[1].duration_since(starts[0]) >= std::time::Duration::from_millis(60));
    server.abort();
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn empty_search_does_not_invalidate_a_cookie_or_change_the_saved_session() {
    let router=Router::new().route("/",get(||async {"<html><body>没有匹配的书籍</body></html>"}));
    let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base=format!("http://{}",listener.local_addr().unwrap());
    let server=tokio::spawn(async move {axum::serve(listener,router).await.unwrap()});
    let source=book_source_from_value(json!({"bookSourceName":"Cookie check","bookSourceUrl":base,"searchUrl":"/","ruleSearch":{"bookList":".book","name":"a@text"}})).unwrap();
    let root=std::env::temp_dir().join(format!("reader-cookie-check-{}",uuid::Uuid::new_v4()));
    let svc=service(&root);
    svc.set_source_cookie("default",&base,"session=original").await.unwrap();
    assert!(!svc.validate_source_cookie("default",&source,"session=candidate","书名").await.unwrap());
    let saved=svc.source_scope("default",&source,||eval_js("cookie.getCookie(baseUrl)","",&base)).unwrap().unwrap();
    assert_eq!(saved,"session=original");
    assert!(svc.set_source_cookie("default",&base,"invalid").await.is_err());
    let saved=svc.source_scope("default",&source,||eval_js("cookie.getCookie(baseUrl)","",&base)).unwrap().unwrap();
    assert_eq!(saved,"session=original");
    server.abort();
}

#[tokio::test(flavor="multi_thread", worker_threads=2)]
async fn login_form_actions_update_fields_and_persist_source_state() {
    let root=std::env::temp_dir().join(format!("reader-login-{}",uuid::Uuid::new_v4()));
    let svc=service(&root);
    let source=book_source_from_value(json!({
        "bookSourceUrl":"https://login-flow.test", "bookSourceName":"Login",
        "loginUi":r#"[{"name":"设备","type":"text"},{"name":"设置","type":"button","action":"configure()"}]"#,
        "jsLib":"var initial = new Packages.java.lang.String('已配置').toString();",
        "loginUrl":"var result = typeof result !== 'undefined' && result ? result : {}; function configure(){source.setVariable(JSON.stringify({device:'fixture'}));java.upLoginData({'设备':initial});java.longToast('设置完成')} function login(){source.putLoginHeader(JSON.stringify({'X-Device':result['设备']}))}"
    })).unwrap();
    let view=svc.login_book_source(&source).await.unwrap();
    assert_eq!(view["mode"],"form");
    let action=svc.run_source_login(&source,Some("button:1".into()),Some(serde_json::Map::new())).await.unwrap();
    assert_eq!(action["values"]["设备"],"已配置");
    assert_eq!(action["messages"][0],"设置完成");
    let values=action["values"].as_object().unwrap().clone();
    svc.run_source_login(&source,Some("login".into()),Some(values)).await.unwrap();
    drop(svc);
    let restored=service(&root);
    assert_eq!(restored.login_book_source(&source).await.unwrap()["values"]["设备"],"已配置");
    let header=restored.source_scope("default",&source,||eval_js("source.getLoginHeader()","","")).unwrap().unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&header).unwrap()["X-Device"],"已配置");
}

/// book.bookUrl 暂存只在搜索/发现页本轮求值内有效。
#[test]
fn book_url_scratch_does_not_poison_book_less_source_evals() {
    let source = book_source_from_value(json!({
        "bookSourceUrl": "https://example.test/novel",
        "bookSourceName": "测试源",
        "ruleSearch": {
            "bookList": "<js>java.getElement('.item')</js>",
            "name": "<js>book.bookUrl = 'data:;base64,QUFB'; '书名'</js>",
            "bookUrl": "@js:book.bookUrl",
        }
    }))
    .unwrap();
    let engine = RuleEngine::new().unwrap();
    let html = "<html><body><div class='item'>条目</div></body></html>";
    let books = engine.search_books(&source, html, "https://example.test/search");
    assert_eq!(books.len(), 1, "搜索必须仍能按约定解析出条目");
    assert_eq!(books[0].book_url, "data:;base64,QUFB", "bookUrl 规则要读回 name 写的暂存地址");

    // 搜索结束后的无书求值不应再看到上一条结果的 bookUrl。
    let leaked = with_source(&source, || {
        eval_js("String(book.bookUrl || '')", "", "https://example.test/ajax/novel/1").unwrap()
    });
    assert_eq!(leaked, "", "book.bookUrl 暂存不能泄漏到搜索作用域之外");

    // 无书求值里的变量应落到书源变量。
    with_source(&source, || {
        eval_js("java.put('util', '{\"ok\":true}')", "", "https://example.test/ajax/novel/1").unwrap()
    });
    let toc_url = "https://example.test/ajax/novel/1?lang=zh";
    let got = with_source(&source, || {
        with_book_context(Some(JsBookContext {
            book: json!({"bookUrl": toc_url, "tocUrl": toc_url}),
            chapter: json!({}),
        }), || with_book_url(Some(toc_url), || eval_js("String(java.get('util'))", "", toc_url).unwrap()))
    });
    assert_eq!(got, "{\"ok\":true}", "目录解析的书籍上下文必须能读回书源变量里的 util");
}

/// 发现页分类调用 startBrowser 打开外站链接时，结果应带回窗口请求。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explore_category_external_link_surfaces_external_window() {
    let router = Router::new().route(
        "/page",
        get(|| async { "<html><body>外站占位页</body></html>" }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let root = std::env::temp_dir().join(format!("reader-explore-link-{}", uuid::Uuid::new_v4()));
    let svc = service(&root);
    let source = book_source_from_value(json!({
        "bookSourceName": "发现页外链",
        "bookSourceUrl": base.clone(),
        "jsLib": "function startBrowser(url, title) { java.startBrowser(url + ', {\"headers\":{\"X-Test\":\"1\"}}', title || url); }",
        "ruleExplore": {
            "bookList": "@js:\nstartBrowser(baseUrl + '/target', '');\n[]"
        }
    }))
    .unwrap();

    let result = svc
        .explore_book_result("default", &source, &format!("{base}/page"), 1)
        .await
        .expect("外站分类应当解析成功");
    assert!(result.books.is_empty());
    let request = result.show_browser.expect("startBrowser 请求不能丢在线程局部里");
    let expected_url = format!("{base}/page/target");
    assert!(request.external_window, "http(s) 外站应走独立 WebView 窗口");
    assert_eq!(request.url, expected_url, "URL 附加配置要已剥离");
    assert_eq!(request.title.as_deref(), Some(expected_url.as_str()));
    assert_eq!(request.book_source_url.as_deref(), Some(base.as_str()));
    assert!(request.panel_id.is_none(), "独立窗口不需要 panelId");
    server.abort();
}

/// 发现页分类使用内联 HTML 时，应返回面板请求。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explore_category_inline_html_stays_in_hosted_panel() {
    let router = Router::new().route(
        "/update",
        get(|| async { "<html><body>更新分类入口</body></html>" }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let html = "<p>更新面板</p>";
    let data_url = format!(
        "data:text/html;charset=utf-8;base64, {}",
        base64::engine::general_purpose::STANDARD.encode(html)
    );
    let source = book_source_from_value(json!({
        "bookSourceName": "发现页更新面板",
        "bookSourceUrl": base.clone(),
        "ruleExplore": {
            "bookList": format!(
                "@js:\njava.startBrowser({}, '更新书源');\n[]",
                serde_json::to_string(&data_url).unwrap()
            )
        }
    }))
    .unwrap();
    let root = std::env::temp_dir().join(format!("reader-explore-panel-{}", uuid::Uuid::new_v4()));
    let svc = service(&root);

    let result = svc
        .explore_book_result("default", &source, &format!("{base}/update"), 1)
        .await
        .expect("更新分类应当解析成功");
    assert!(result.books.is_empty());
    let request = result.show_browser.expect("startBrowser(data:) 应当产出面板请求");
    assert!(!request.external_window);
    assert_eq!(request.title.as_deref(), Some("更新书源"));
    assert!(request.panel_id.as_deref().is_some_and(|id| !id.is_empty()), "内联 HTML 面板必须登记 panelId");
    assert!(request.url.is_empty(), "data URI 不应原样交给前端");
    server.abort();
}

/// 登录校验脚本的 toast 应随发现页结果回传，解析失败时也不能丢掉。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explore_returns_login_check_toast_when_parse_fails() {
    let router = Router::new().route(
        "/novels",
        get(|| async { "<html><body>not json</body></html>" }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let source = book_source_from_value(json!({
        "bookSourceName": "登录提示",
        "bookSourceUrl": base.clone(),
        "loginCheckJs": "java.longToast('登录状态异常，请使用备份恢复');\njava.getStrResponse(null, null)",
        "ruleExplore": {
            "bookList": "@js:\nJSON.parse(result).body.page.items"
        }
    }))
    .unwrap();
    let root = std::env::temp_dir().join(format!("reader-explore-toast-{}", uuid::Uuid::new_v4()));
    let svc = service(&root);

    let result = svc
        .explore_book_result("default", &source, &format!("{base}/novels"), 1)
        .await
        .expect("带登录提示的解析失败应以结果形式返回");
    assert!(result.books.is_empty());
    assert_eq!(result.messages, vec!["登录状态异常，请使用备份恢复"]);
    assert!(result.error.as_deref().is_some_and(|err| err.contains("书源解析失败")), "{:?}", result.error);
    server.abort();
}

/// 发现页控件的 action 中 startBrowser(http URL) 应走独立窗口。
#[test]
fn explore_action_external_start_browser_stays_external_window() {
    let root = std::env::temp_dir().join(format!("reader-explore-action-{}", uuid::Uuid::new_v4()));
    let svc = service(&root);
    let source = book_source_from_value(json!({
        "bookSourceName": "外链按钮",
        "bookSourceUrl": "https://explore-external-action.test"
    }))
    .unwrap();

    let outcome = svc
        .explore_action(&source, "java.startBrowser('https://example.test/page', '外站')", &std::collections::HashMap::new())
        .expect("startBrowser 应当执行成功");
    let request = outcome.show_browser.expect("应当回传独立窗口请求");
    assert!(request.external_window);
    assert_eq!(request.url, "https://example.test/page");
    assert_eq!(request.title.as_deref(), Some("外站"));
    assert!(request.panel_id.is_none());
}
