//! JSON-RPC 2.0 + MCP 协议适配: 只实现 `initialize` / `ping` / `tools/list` /
//! `tools/call`, 其余通知静默吞掉。不声明 `resources` / `prompts` / `sampling`,
//! 客户端就不会来问。
//!
//! 无状态: 不签发 `Mcp-Session-Id`。

use serde_json::{json, Value};

use crate::api::AppState;
use super::tools;

/// 客户端没指定版本时回这个。2025-06-18 是当前带 `structuredContent` 的版本。
pub const DEFAULT_PROTOCOL_VERSION: &str = "2025-06-18";

#[derive(Debug, serde::Deserialize)]
pub struct RpcRequest {
    #[serde(default)]
    pub jsonrpc: Option<String>,
    /// 缺省即通知; 有值(含 null 以外的任何值)即请求。
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

pub fn success(id: Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

pub fn error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {"code": code, "message": message.into()},
    })
}

/// 处理一个 JSON-RPC 请求。返回 `None` 表示这是通知, 不该回响应体。
pub async fn dispatch(state: &AppState, request: RpcRequest) -> Option<Value> {
    // 通知(initialized、cancelled 等)一律不回包。规范也要求回 202 空体。
    let id = request.id.clone()?;

    match request.method.as_str() {
        "initialize" => Some(success(id, initialize_result(&request.params))),
        "ping" => Some(success(id, json!({}))),
        "tools/list" => Some(success(id, json!({"tools": tools::definitions()}))),
        "tools/call" => {
            let name = request
                .params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("");
            if name.is_empty() {
                return Some(error(id, -32602, "tools/call 缺少 name"));
            }
            // 未知工具是客户端用错了接口, 属于协议层错误; 工具内部失败才是
            // `isError`。两者混在一起会让客户端把"拼错名字"当成"站点挂了"。
            if !tools::names().contains(&name) {
                return Some(error(id, -32602, format!("未知工具: {name}")));
            }
            let arguments = request
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            // 工具自身的失败走 `isError`, 不是 JSON-RPC 的 error —— 后者会被
            // 客户端当成协议故障, 连 content 都不展示。
            Some(match tools::call(state, name, &arguments).await {
                Ok(payload) => success(id, tool_ok(payload)),
                Err(err) => success(id, tool_failed(&err.message)),
            })
        }
        other => Some(error(id, -32601, format!("未知方法: {other}"))),
    }
}

fn initialize_result(params: &Value) -> Value {
    // 原样回显客户端请求的版本: 三个稳定版在"只有 tools"这件事上语义一致,
    // 回显能避免较老的客户端因为版本号不等而直接断开。
    let version = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_PROTOCOL_VERSION);

    json!({
        "protocolVersion": version,
        "capabilities": {"tools": {"listChanged": false}},
        "serverInfo": {"name": "reader-mcp", "version": env!("CARGO_PKG_VERSION")},
        "instructions": "这些工具用来调试和修复「阅读」的 JSON 书源。先用 list_book_sources 找到 bookSourceUrl, 或者直接把书源 JSON 传给 bookSource 调试。要改规则: get_book_source 拿原文 → 改几处 → save_book_source 先预演(不传 confirm, 只返回字段级 diff) → 核对无误再传 confirm=true 落库。debug_source_step 一次只跑一条链路, 按 search → bookInfo → toc → content 定位问题; 结果里的 warnings 指站点反爬, result 为空指规则没命中。"
    })
}

/// 成功结果。对象型结果同时放进 `structuredContent`(2025-06-18 起支持),
/// 文本型客户端仍能从 `content` 读到同样的 JSON。
fn tool_ok(payload: Value) -> Value {
    // 字符串结果直接当文本, 免得客户端看到一层多余的双引号转义。
    let text = match &payload {
        Value::String(text) => text.clone(),
        other => serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()),
    };
    let mut result = json!({
        "content": [{"type": "text", "text": text}],
        // 显式写 false: 规范里默认值就是 false, 但有的客户端只认字段存在。
        "isError": false,
    });
    if payload.is_object() {
        result["structuredContent"] = payload;
    }
    result
}

fn tool_failed(message: &str) -> Value {
    json!({
        "content": [{"type": "text", "text": message}],
        "isError": true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initialize_echoes_the_client_version() {
        let result = initialize_result(&json!({"protocolVersion": "2024-11-05"}));
        assert_eq!(result["protocolVersion"], "2024-11-05");
        assert_eq!(result["capabilities"]["tools"]["listChanged"], false);
        assert_eq!(result["serverInfo"]["name"], "reader-mcp");
    }

    #[test]
    fn initialize_falls_back_to_the_current_version() {
        let result = initialize_result(&json!({}));
        assert_eq!(result["protocolVersion"], DEFAULT_PROTOCOL_VERSION);
    }

    #[test]
    fn notifications_have_no_id_and_are_not_answered() {
        let request: RpcRequest =
            serde_json::from_value(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
                .unwrap();
        assert!(request.id.is_none(), "没有 id 的通知不该回包");
    }

    #[test]
    fn success_and_error_keep_the_jsonrpc_envelope() {
        assert_eq!(success(json!(1), json!({}))["id"], 1);
        let err = error(json!("a"), -32601, "nope");
        assert_eq!(err["error"]["code"], -32601);
        assert_eq!(err["error"]["message"], "nope");
    }

    #[test]
    fn structured_payload_is_mirrored_into_text_content() {
        let payload = json!({"total": 1, "sources": []});
        let result = tool_ok(payload);
        assert_eq!(result["structuredContent"]["total"], 1);
        let text = result["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"total\": 1"));
        assert_eq!(result["isError"], false);
    }

    #[test]
    fn scalars_skip_structured_content() {
        // 规范要求 structuredContent 是对象; 标量结果只给文本。
        let result = tool_ok(json!("纯文本"));
        assert!(result.get("structuredContent").is_none());
        assert_eq!(result["content"][0]["text"], "纯文本");
    }

    #[test]
    fn tool_failures_are_marked_is_error() {
        let result = tool_failed("未找到书源");
        assert_eq!(result["isError"], true);
        assert_eq!(result["content"][0]["text"], "未找到书源");
    }
}
