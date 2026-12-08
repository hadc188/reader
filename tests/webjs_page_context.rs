//! `@webjs:` 页面上下文与 `exploreUrl` 多分类切分的回归测试。

use axum::{
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use reader_rust::{
    crawler::http_client::HttpClient,
    model::book_source::book_source_from_value,
    parser::rule_engine::RuleEngine,
    service::book_service::BookService,
    storage::cache::file_cache::FileCache,
};
use serde_json::json;

const TOKEN: &str = "token-123";
const PAGE_HTML: &str = r#"<html><head><title>第1章</title></head><body>
<script id="pageBootstrap" type="application/json">{"index":{"bookId":"1001","id":"1002"}}</script>
</body></html>"#;

fn test_service() -> BookService {
    let root = std::env::temp_dir().join(format!("webjs-test-{}", uuid::Uuid::new_v4()));
    BookService::new(
        HttpClient::new(5, None).expect("http client"),
        RuleEngine::new().expect("rule engine"),
        FileCache::new(root.join("cache")),
        root.to_string_lossy().as_ref(),
    )
}

/// 章节页：下发设备 cookie，并提供脚本要读的 bootstrap JSON。
async fn chapter_page() -> impl IntoResponse {
    (
        [(header::SET_COOKIE, "device_id=dev-1; Path=/")],
        PAGE_HTML,
    )
}

/// 换证接口：要求 `X-Requested-With` 与同域 `Referer`。
async fn token_api(headers: HeaderMap) -> Response {
    let xhr = headers
        .get("x-requested-with")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.eq_ignore_ascii_case("XMLHttpRequest"))
        .unwrap_or(false);
    let referer_ok = headers
        .get(header::REFERER)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.contains("/book/1/2.html"))
        .unwrap_or(false);
    if !xhr || !referer_ok {
        return StatusCode::FORBIDDEN.into_response();
    }
    (
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, format!("site_token={TOKEN}; Path=/"))],
    )
        .into_response()
}

/// 正文接口：同时校验 Cookie 与 `X-Site-Token`。
async fn chapter_api(headers: HeaderMap) -> Response {
    let cookie_ok = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.contains(&format!("site_token={TOKEN}")))
        .unwrap_or(false);
    let token_ok = headers
        .get("x-site-token")
        .and_then(|value| value.to_str().ok())
        .map(|value| value == TOKEN)
        .unwrap_or(false);
    if !cookie_ok || !token_ok {
        return StatusCode::BAD_REQUEST.into_response();
    }
    Json(json!({
        "code": 200,
        "msg": "ok",
        "data": { "contentHtml": "<div id=\"content\"><p>第一段</p><p>第二段</p></div>" }
    }))
    .into_response()
}

/// 页面上下文脚本：读 bootstrap、换证、带 token 取正文。
const WEBJS_CONTENT_RULE: &str = r#"@webjs:(function () {
  function readIds() {
    var boot = document.getElementById('pageBootstrap');
    if (!boot) return null;
    var data = JSON.parse(boot.textContent);
    return [data.index.bookId, data.index.id];
  }
  function token() {
    var matched = String(document.cookie || '').match(/site_token=([^;]+)/);
    return matched ? matched[1] : '';
  }
  function load(ids) {
    var renew = new XMLHttpRequest();
    renew.open('POST', '/api/token', false);
    renew.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    renew.send('');
    var tok = token();
    if (!tok) return { error: 'no token' };
    var page = new XMLHttpRequest();
    page.open('GET', '/api/chapter?bookId=' + ids[0] + '&indexId=' + ids[1], false);
    page.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    page.setRequestHeader('X-Site-Token', tok);
    page.send('');
    var body = JSON.parse(page.responseText || '{}');
    return body && body.data && body.data.contentHtml ? { html: body.data.contentHtml } : { error: 'status=' + page.status };
  }
  var ids = readIds();
  if (!ids) return '';
  var first = load(ids);
  if (!first.html) first = load(ids);
  return first.html || '';
})()"#;

#[test]
fn webjs_prefix_is_detected_and_runs() {
    let source = book_source_from_value(json!({
        "bookSourceName": "webjs 前缀",
        "bookSourceUrl": "https://example.test",
        "ruleContent": { "content": "@webjs:(function(){ return 'hello-webjs'; })()" }
    }))
    .unwrap();
    let engine = RuleEngine::new().unwrap();
    let content = engine.content(
        &source,
        "<html><body>page</body></html>",
        "https://example.test/book/1",
        None,
    );
    assert_eq!(content, "hello-webjs");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn webjs_content_rule_runs_in_page_context_with_cookie_jar() {
    let app = Router::new()
        .route("/book/1/2.html", get(chapter_page))
        .route("/api/token", post(token_api))
        .route("/api/chapter", get(chapter_api));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let source: reader_rust::model::book_source::BookSource = book_source_from_value(json!({
        "bookSourceName": "webjs 页面上下文",
        "bookSourceUrl": base,
        "enabledCookieJar": true,
        "ruleContent": { "content": WEBJS_CONTENT_RULE }
    }))
    .unwrap();

    let service = test_service();
    let content = service
        .get_content(
            "default",
            &format!("{base}/book/1.html"),
            &source,
            &format!("{base}/book/1/2.html"),
        )
        .await
        .expect("webjs 正文应能取到");

    assert!(content.contains("第一段"), "正文应包含接口返回的段落: {content}");
    assert!(content.contains("第二段"), "正文应包含接口返回的段落: {content}");
    server.abort();
}

#[test]
fn explore_url_with_triple_ampersands_yields_every_category() {
    let base = "https://example.test";
    let explore = format!(
        "玄幻奇幻::{base}/book/list.html?c=1&page={{{{page}}}}&&&\
         武侠仙侠::{base}/book/list.html?c=2&page={{{{page}}}}&&&\
         都市言情::{base}/book/list.html?c=3&page={{{{page}}}}&&&\
         历史军事::{base}/book/list.html?c=4&page={{{{page}}}}"
    );
    let source = book_source_from_value(json!({
        "bookSourceName": "分类切分",
        "bookSourceUrl": base,
        "exploreUrl": explore
    }))
    .unwrap();

    let service = test_service();
    let kinds = service.explore_kinds(&source).expect("explore kinds");

    let titles: Vec<&str> = kinds.iter().map(|kind| kind.title.as_str()).collect();
    assert_eq!(titles, ["玄幻奇幻", "武侠仙侠", "都市言情", "历史军事"]);
    assert!(
        titles.iter().all(|title| !title.starts_with('&')),
        "连续 & 应被整段吃掉: {titles:?}"
    );
    assert!(kinds[1].url.as_deref().unwrap().contains("c=2"));
}
