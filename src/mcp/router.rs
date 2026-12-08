//! MCP 的 HTTP 适配层(Streamable HTTP 无状态形态)。
//!
//! 只有 `POST /mcp`: 收 JSON-RPC 回 JSON。`GET` 回 405, `DELETE` 回 204 兼容按有状态
//! 实现的客户端。不做鉴权, 边界靠只监听 127.0.0.1。

use axum::{
    body::Bytes,
    extract::State,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde_json::Value;

use crate::api::AppState;
use super::{protocol, McpOptions};

#[derive(Clone)]
struct McpCtx {
    state: AppState,
}

pub fn build(state: AppState, _options: McpOptions) -> Router {
    Router::new()
        .route(
            "/mcp",
            post(handle_mcp)
                .get(method_not_allowed)
                .delete(close_session),
        )
        .with_state(McpCtx { state })
}

async fn handle_mcp(State(ctx): State<McpCtx>, body: Bytes) -> Response {
    // 批量请求在 2025-06-18 已从规范移除。明确拒绝, 好过解析失败后回一个
    // 只会让客户端困惑的 -32700。
    if body.iter().find(|byte| !byte.is_ascii_whitespace()) == Some(&b'[') {
        return Json(protocol::error(
            Value::Null,
            -32600,
            "不支持 JSON-RPC 批量请求, 请逐条发送",
        ))
        .into_response();
    }

    let request = match serde_json::from_slice::<protocol::RpcRequest>(&body) {
        Ok(request) => request,
        Err(err) => {
            return Json(protocol::error(
                Value::Null,
                -32700,
                format!("请求不是合法的 JSON-RPC: {err}"),
            ))
            .into_response()
        }
    };

    match protocol::dispatch(&ctx.state, request).await {
        Some(response) => Json(response).into_response(),
        // 通知: 202 + 空体, 与规范一致。
        None => StatusCode::ACCEPTED.into_response(),
    }
}

async fn method_not_allowed() -> Response {
    (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST, DELETE")], "").into_response()
}

async fn close_session() -> StatusCode {
    StatusCode::NO_CONTENT
}
