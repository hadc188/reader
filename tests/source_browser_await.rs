//! `java.startBrowserAwait(url, title)` 的等待语义：窗口关闭后才继续脚本。
use reader_rust::service::source_browser;

#[test]
fn start_browser_await_keeps_the_visible_external_window_contract() {
    let source = reader_rust::model::book_source::book_source_from_value(serde_json::json!({
        "bookSourceName": "登录源",
        "bookSourceUrl": "https://example.test"
    }))
    .unwrap();
    let observed = std::sync::Arc::new(std::sync::Mutex::new(None));
    let observed_by_handler = std::sync::Arc::clone(&observed);
    let handler: source_browser::BrowserHandler = source_browser::BrowserHandler::interactive(move |request| {
        *observed_by_handler.lock().unwrap() = Some(request.clone());
        source_browser::complete_external_window(
            request.await_panel_id.as_deref().unwrap(),
            &request.url,
        );
        Ok(())
    });
    let request = reader_rust::service::book_service::ShowBrowserRequest {
        url: "https://example.test/login".to_string(),
        html: None,
        preload_js: None,
        options: None,
        title: Some("登录".to_string()),
        await_result: true,
        panel_id: None,
        external_window: true,
        book_source_url: Some("https://example.test".to_string()),
        await_panel_id: None,
        headless: false,
        delay_ms: 0,
        headers: Vec::new(),
    };

    let page = source_browser::with_browser_handler(&source, Some(handler), || {
        source_browser::await_external_window(request)
    })
    .unwrap()
    .unwrap();

    assert_eq!(page.url, "https://example.test/login");
    let request = observed.lock().unwrap().clone().expect("应收到可见窗口请求");
    assert!(request.external_window);
    assert!(!request.headless);
    assert!(request.await_result);
}

/// 无登录上下文时 `await_external_window` 必须立即报错，避免阻塞。
#[test]
fn await_without_login_context_fails_fast() {
    let request = reader_rust::service::book_service::ShowBrowserRequest {
        url: "https://example.test/login".to_string(),
        html: None,
        preload_js: None,
        options: None,
        title: Some("登录".to_string()),
        await_result: true,
        panel_id: None,
        external_window: true,
        book_source_url: Some("https://example.test".to_string()),
        await_panel_id: None,
        headless: false,
        delay_ms: 0,
        headers: Vec::new(),
    };

    let started = std::time::Instant::now();
    let err = source_browser::await_external_window(request).unwrap_err();
    assert!(
        err.contains("登录窗口"),
        "应在缺少登录上下文时明确报错，实际: {err}"
    );
    // 必须是「立刻失败」而不是「等超时」。
    assert!(
        started.elapsed() < std::time::Duration::from_secs(2),
        "缺少上下文时必须立刻返回，实际耗时 {:?}",
        started.elapsed()
    );
}

/// 关窗通知发给不存在的 id 不应 panic（用户可能重复关、或窗口没建起来）。
#[test]
fn completing_unknown_window_is_harmless() {
    source_browser::complete_external_window("external-does-not-exist", "https://example.com/");
    // 再来一次也不应出问题（幂等）。
    source_browser::complete_external_window("external-does-not-exist", "https://example.com/");
}

/// 取消一个不存在的等待同样不应 panic。
#[test]
fn cancelling_unknown_window_is_harmless() {
    source_browser::cancel_browser("external-does-not-exist");
}

#[test]
fn background_only_handler_rejects_visible_window_requests() {
    let handler = source_browser::BrowserHandler::interactive(|_| Ok(())).background_only();
    assert!(!handler.allows_visible_verification());
    let visible = reader_rust::service::book_service::ShowBrowserRequest {
        url: "https://example.test/search".to_string(),
        html: None,
        preload_js: None,
        options: None,
        title: None,
        await_result: true,
        panel_id: None,
        external_window: true,
        book_source_url: Some("https://example.test".to_string()),
        await_panel_id: Some("await-1".to_string()),
        headless: false,
        delay_ms: 0,
        headers: Vec::new(),
    };
    let error = handler.call(visible).unwrap_err();
    assert!(
        error.contains("不弹出网页验证窗口"),
        "批量任务必须明确拒绝可见验证窗口，实际: {error}"
    );

    let headless = reader_rust::service::book_service::ShowBrowserRequest {
        url: "https://example.test/toc".to_string(),
        html: None,
        preload_js: None,
        options: None,
        title: None,
        await_result: true,
        panel_id: None,
        external_window: false,
        book_source_url: Some("https://example.test".to_string()),
        await_panel_id: Some("background-1".to_string()),
        headless: true,
        delay_ms: 0,
        headers: Vec::new(),
    };
    assert!(handler.call(headless).is_ok());
}
