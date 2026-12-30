use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use reader_rust::{
    crawler::{http_client::HttpClient, url_analyzer::analyze_url},
    model::book_source::book_source_from_value,
    parser::rule_engine::RuleEngine,
    service::{
        book_service::BookService,
        source_browser::{cancel_browser, complete_external_window_page, BrowserHandler},
    },
    storage::cache::file_cache::FileCache,
};
use serde_json::json;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex,
};

fn service(storage: &std::path::Path) -> BookService {
    BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(storage.join("cache")),
        storage.to_str().unwrap(),
    )
}

#[test]
fn webview_toc_rule_keeps_referer_and_webview_options() {
    let source = book_source_from_value(json!({
        "bookSourceName": "测试源",
        "bookSourceUrl": "https://example.test",
        "ruleBookInfo": {"tocUrl": "https://example.test/api/chapters/1.html,\r\n    {\"method\": \"GET\", \"headers\": {\"referer\": \"https://example.test/book/1/index.html\"}, \"webView\": true}"}
    }))
    .unwrap();
    let toc_rule = source.rule_book_info.as_ref().unwrap().toc_url.as_deref().unwrap();

    let spec = analyze_url(
        toc_rule,
        "",
        1,
        "https://example.test/book/1.html",
        &source,
    )
    .unwrap();

    assert_eq!(
        spec.url,
        "https://example.test/api/chapters/1.html"
    );
    assert!(spec.web_view);
    assert!(spec.headers.iter().any(|(name, value)| {
        name.eq_ignore_ascii_case("referer")
            && value == "https://example.test/book/1/index.html"
    }));
}

#[tokio::test]
async fn webview_toc_uses_hidden_backstage_without_visible_window_or_http_preflight() {
    let hits = Arc::new(AtomicUsize::new(0));
    let hit_counter = Arc::clone(&hits);
    let app = Router::new().route(
        "/api/chapters/1.html",
        get(move || {
            let hit_counter = Arc::clone(&hit_counter);
            async move {
                hit_counter.fetch_add(1, Ordering::SeqCst);
                Html("<p>unexpected HTTP preflight</p>")
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let storage = std::env::temp_dir().join(format!(
        "reader-source-hidden-webview-{}",
        uuid::Uuid::new_v4()
    ));
    let service = service(&storage);
    let toc_url = format!(
        r#"http://{addr}/api/chapters/1.html,{{"method":"GET","headers":{{"referer":"http://{addr}/book/1/index.html"}},"webView":true,"webJs":"document.documentElement.outerHTML","webViewDelayTime":250}}"#
    );
    let source = book_source_from_value(json!({
        "bookSourceName": "测试源",
        "bookSourceUrl": format!("http://{addr}"),
        "ruleBookInfo": {"tocUrl": toc_url},
        "ruleToc": {
            "chapterList": "li",
            "chapterName": "a@text"
        }
    }))
    .unwrap();
    let observed = Arc::new(Mutex::new(None));
    let observed_by_handler = Arc::clone(&observed);
    let handler: BrowserHandler = BrowserHandler::interactive(move |request| {
        *observed_by_handler.lock().unwrap() = Some(request.clone());
        complete_external_window_page(
            request.await_panel_id.as_deref().unwrap(),
            &request.url,
            r#"<html><body><ul><li><a href="/chapter/1">第一章</a></li></ul></body></html>"#,
        );
        Ok(())
    });

    let (chapters, _) = service
        .get_chapter_list_first_page_with_browser(
            "default",
            &source,
            source
                .rule_book_info
                .as_ref()
                .unwrap()
                .toc_url
                .as_deref()
                .unwrap(),
            Some(handler),
        )
        .await
        .unwrap();

    assert_eq!(chapters.len(), 1);
    assert_eq!(chapters[0].title, "第一章");
    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "webView:true 应由后台 WebView 直接加载，不能先走普通 HTTP"
    );
    let request = observed.lock().unwrap().clone().expect("应收到后台网页请求");
    assert!(request.headless);
    assert!(!request.external_window);
    assert!(request.await_result);
    assert_eq!(request.delay_ms, 250);
    assert_eq!(
        request.preload_js.as_deref(),
        Some("document.documentElement.outerHTML")
    );
    assert!(request.headers.iter().any(|(name, value)| {
        name.eq_ignore_ascii_case("referer")
            && value == &format!("http://{addr}/book/1/index.html")
    }));

    server.abort();
    let _ = tokio::fs::remove_dir_all(storage).await;
}

#[derive(Clone, Default)]
struct ChallengeGate {
    hits: Arc<AtomicUsize>,
    verified: Arc<AtomicBool>,
}

async fn challenge_then_content(State(gate): State<ChallengeGate>) -> Response {
    gate.hits.fetch_add(1, Ordering::SeqCst);
    if !gate.verified.load(Ordering::SeqCst) {
        let mut headers = HeaderMap::new();
        headers.insert("cf-mitigated", "challenge".parse().unwrap());
        (
            StatusCode::FORBIDDEN,
            headers,
            Html("<html><head><title>Just a moment...</title></head></html>"),
        )
            .into_response()
    } else {
        Html("<html><body><div id=\"content\">第一段正文</div></body></html>")
            .into_response()
    }
}

#[tokio::test]
async fn login_check_browser_retries_even_when_script_returns_original_response() {
    let gate = ChallengeGate::default();
    let app = Router::new()
        .route("/chapter", get(challenge_then_content))
        .with_state(gate.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let storage = std::env::temp_dir().join(format!(
        "reader-source-browser-verification-{}",
        uuid::Uuid::new_v4()
    ));
    let service = service(&storage);
    let source = book_source_from_value(json!({
        "bookSourceName": "挑战源",
        "bookSourceUrl": format!("http://{addr}"),
        "loginCheckJs": "if (result.body().match(/<title>(请稍候…|Just a moment...)<\\/title>/)) { java.startBrowserAwait(result.url(), '验证'); } result",
        "ruleContent": {"content": "#content@text"}
    }))
    .unwrap();
    let chapter_url = format!("http://{addr}/chapter,{{\"retry\":0}}");
    let window_body_handler: BrowserHandler = BrowserHandler::interactive(|request| {
        complete_external_window_page(
            request.await_panel_id.as_deref().unwrap(),
            &request.url,
            "<html><body><div id=\"content\">窗口正文</div></body></html>",
        );
        Ok(())
    });

    let content = service
        .get_content_with_stage_and_browser(
            "default",
            &format!("http://{addr}/book"),
            &source,
            &chapter_url,
            None,
            None,
            Some(window_body_handler),
        )
        .await
        .unwrap();

    assert_eq!(content, "窗口正文");
    assert!(
        gate.hits.load(Ordering::SeqCst) >= 2,
        "浏览器完成后应先重试原章节，HTTP 仍被拒绝时回退到窗口最终正文"
    );
    server.abort();
    let _ = tokio::fs::remove_dir_all(storage).await;
}

#[tokio::test]
async fn cloudflare_challenge_without_login_check_js_does_not_open_visible_browser() {
    let gate = ChallengeGate::default();
    let app = Router::new()
        .route("/toc", get(challenge_then_content))
        .with_state(gate.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let storage = std::env::temp_dir().join(format!(
        "reader-source-browser-verification-{}",
        uuid::Uuid::new_v4()
    ));
    let service = service(&storage);
    let source = book_source_from_value(json!({
        "bookSourceName": "挑战目录源",
        "bookSourceUrl": format!("http://{addr}"),
        "ruleToc": {
            "chapterList": "div",
            "chapterName": "@text",
            "chapterUrl": "@data-url"
        }
    }))
    .unwrap();
    let toc_url = format!("http://{addr}/toc,{{\"retry\":0}}");
    let window_opened = Arc::new(AtomicBool::new(false));
    let window_opened_by_handler = Arc::clone(&window_opened);
    let handler: BrowserHandler = BrowserHandler::interactive(move |request| {
        window_opened_by_handler.store(true, Ordering::SeqCst);
        complete_external_window_page(
            request.await_panel_id.as_deref().unwrap(),
            &request.url,
            "<html><body><div>不应打开验证窗口</div></body></html>",
        );
        Ok(())
    });

    let (chapters, pagination) = service
        .get_chapter_list_first_page_with_browser(
            "default",
            &source,
            &toc_url,
            Some(handler),
        )
        .await
        .unwrap();

    assert!(chapters.is_empty());
    assert!(pagination.pending_urls.is_empty());
    assert!(!window_opened.load(Ordering::SeqCst));
    assert_eq!(gate.hits.load(Ordering::SeqCst), 1);
    server.abort();
    let _ = tokio::fs::remove_dir_all(storage).await;
}

#[tokio::test]
async fn closing_an_unfinished_challenge_does_not_retry() {
    let gate = ChallengeGate::default();
    let app = Router::new()
        .route("/chapter", get(challenge_then_content))
        .with_state(gate.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let storage = std::env::temp_dir().join(format!(
        "reader-source-browser-verification-{}",
        uuid::Uuid::new_v4()
    ));
    let service = service(&storage);
    let source = book_source_from_value(json!({
        "bookSourceName": "提前关窗源",
        "bookSourceUrl": format!("http://{addr}"),
        "loginCheckJs": "java.startBrowserAwait(result.url(), '验证'); result",
        "ruleContent": {"content": "#content@text"}
    }))
    .unwrap();
    let hits_at_cancel = Arc::new(AtomicUsize::new(0));
    let cancelled: BrowserHandler = {
        let gate = gate.clone();
        let hits_at_cancel = Arc::clone(&hits_at_cancel);
        BrowserHandler::interactive(move |request| {
            hits_at_cancel.store(gate.hits.load(Ordering::SeqCst), Ordering::SeqCst);
            cancel_browser(request.await_panel_id.as_deref().unwrap());
            Ok(())
        })
    };
    let chapter_url = format!("http://{addr}/chapter,{{\"retry\":0}}");

    let error = service
        .get_content_with_stage_and_browser(
            "default",
            &format!("http://{addr}/book"),
            &source,
            &chapter_url,
            None,
            None,
            Some(cancelled),
        )
        .await
        .unwrap_err();

    assert!(error.to_string().contains("验证尚未完成"), "{error}");
    assert!(!gate.verified.load(Ordering::SeqCst));
    assert_eq!(
        gate.hits.load(Ordering::SeqCst),
        hits_at_cancel.load(Ordering::SeqCst)
    );
    server.abort();
    let _ = tokio::fs::remove_dir_all(storage).await;
}

#[derive(Clone)]
struct RefererGate {
    hits: Arc<AtomicUsize>,
    verified: Arc<AtomicBool>,
    expected_referer: Arc<String>,
}

async fn challenge_then_require_referer(
    State(gate): State<RefererGate>,
    headers: HeaderMap,
) -> Response {
    gate.hits.fetch_add(1, Ordering::SeqCst);
    if headers
        .get("referer")
        .and_then(|value| value.to_str().ok())
        != Some(gate.expected_referer.as_str())
    {
        return (
            StatusCode::FORBIDDEN,
            Html("<html><body>missing referer</body></html>"),
        )
            .into_response();
    }
    if !gate.verified.load(Ordering::SeqCst) {
        let mut headers = HeaderMap::new();
        headers.insert("cf-mitigated", "challenge".parse().unwrap());
        return (
            StatusCode::FORBIDDEN,
            headers,
            Html("<html><head><title>Just a moment...</title></head></html>"),
        )
            .into_response();
    }
    Html("<html><body><div>目录正文</div></body></html>").into_response()
}

#[tokio::test]
async fn browser_verification_retry_keeps_request_headers_and_options() {
    let gate = RefererGate {
        hits: Arc::new(AtomicUsize::new(0)),
        verified: Arc::new(AtomicBool::new(false)),
        expected_referer: Arc::new(String::new()),
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let gate = RefererGate {
        expected_referer: Arc::new(format!("http://{addr}/book/1/index.html")),
        ..gate
    };
    let app = Router::new()
        .route("/toc", get(challenge_then_require_referer))
        .with_state(gate.clone());
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let storage = std::env::temp_dir().join(format!(
        "reader-source-browser-referer-{}",
        uuid::Uuid::new_v4()
    ));
    let service = service(&storage);
    let source = book_source_from_value(json!({
        "bookSourceName": "目录 Referer 源",
        "bookSourceUrl": format!("http://{addr}"),
        "loginCheckJs": "java.startBrowserAwait(result.url(), '验证'); result",
        "ruleToc": {
            "chapterList": "div",
            "chapterName": "@text"
        }
    }))
    .unwrap();
    let toc_url = format!(
        r#"http://{addr}/toc,{{"headers":{{"Referer":"http://{addr}/book/1/index.html"}},"retry":0}}"#
    );
    let verified = gate.verified.clone();
    let handler: BrowserHandler = BrowserHandler::interactive(move |request| {
        verified.store(true, Ordering::SeqCst);
        complete_external_window_page(
            request.await_panel_id.as_deref().unwrap(),
            &request.url,
            "",
        );
        Ok(())
    });

    let (chapters, _) = service
        .get_chapter_list_first_page_with_browser("default", &source, &toc_url, Some(handler))
        .await
        .unwrap();

    assert_eq!(chapters.len(), 1);
    assert_eq!(chapters[0].title, "目录正文");
    assert!(gate.hits.load(Ordering::SeqCst) >= 2);
    server.abort();
    let _ = tokio::fs::remove_dir_all(storage).await;
}
