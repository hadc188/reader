use crate::api::commands::{decode_header_file_name, decode_upload_body};
use crate::api::AppState;
use crate::error::error::{ApiResponse, AppError};
use crate::model::book_source::{book_source_from_value, BookSource};
use crate::service::local_epub_book::is_local_epub_origin;
use crate::service::local_pdf_book::is_local_pdf_origin;
use crate::service::local_txt_book::is_local_txt_origin;use crate::service::book_source_service::{
    book_source_has_group, set_invalid_book_source_group, INVALID_BOOK_SOURCE_GROUP,
};
use crate::util::text::normalize_source_url;
use base64::Engine as _;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;
use tokio::task::JoinSet;

const MAX_TEST_SOURCE_BATCH_SIZE: usize = 100;
static SOURCE_TEST_CANCELLATIONS: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// 同一时刻只处理一次书源外链窗口替换，避免连续点击时并发创建同名窗口。
static EXTERNAL_WINDOW_GATE: Lazy<tokio::sync::Mutex<()>> =
    Lazy::new(|| tokio::sync::Mutex::new(()));
const BACKGROUND_WEBVIEW_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Deserialize)]
pub struct BookSourceUrlParam {
    #[serde(rename = "bookSourceUrl")]
    book_source_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ExploreKindsRequest {
    #[serde(rename = "bookSourceUrl")]
    book_source_url: Option<String>,
    #[serde(rename = "bookSource")]
    book_source: Option<BookSource>,
    /// 发现页控件当前取值（legado `InfoMap`）。JS 型 exploreUrl 会读它来决定
    /// 生成哪些分类，并可能写回默认值。
    #[serde(rename = "infoMap")]
    info_map: Option<std::collections::HashMap<String, String>>,
}

/// 发现页控件 `action` 的求值请求。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreActionRequest {
    pub book_source_url: Option<String>,
    pub book_source: Option<BookSource>,
    /// 要执行的 `action` 脚本。
    pub action: String,
    #[serde(default)]
    pub info_map: std::collections::HashMap<String, String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct TestBookSourcesRequest {
    pub book_source_urls: Option<Vec<String>>,
    pub keyword: Option<String>,
    pub mark_invalid: Option<bool>,
    pub concurrent: Option<usize>,
    pub task_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelBookSourceTestRequest {
    pub task_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestBookSourceItem {
    book_source_url: String,
    book_source_name: String,
    valid: bool,
    search_ok: bool,
    explore_ok: bool,
    keyword: String,
    explore_url: Option<String>,
    search_error: Option<String>,
    explore_error: Option<String>,
    marked_invalid: bool,
    /// 该条因用户中止而未检测完成(既不算有效也不算失效)。
    cancelled: bool,
    group: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestBookSourcesResponse {
    total: usize,
    valid: usize,
    invalid: usize,
    marked_invalid: usize,
    cancelled: bool,
    /// 因中止而未完成的条数, 供前端如实提示"已中止, N 个未检测"。
    cancelled_count: usize,
    results: Vec<TestBookSourceItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BookSourceTestProgress {
    task_id: String,
    total: usize,
    completed: usize,
    valid: usize,
    invalid: usize,
    cancelled: bool,
}

#[derive(Debug, Deserialize)]
pub struct UsernameParam {
    pub username: Option<String>,
}

/// `save_book_source` 的共享实现 (Tauri command 与 Web HTTP handler 共用)。
pub async fn save_book_source_core(
    state: &AppState,
    req: serde_json::Value,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let source =
        book_source_from_value(req).map_err(|e| AppError::BadRequest(e.to_string()))?;
    let existing_source = state
        .book_source_service
        .get(&user_ns, &source.book_source_url)
        .await?;
    let source_became_available = source_became_available(existing_source.as_ref(), &source);
    state.book_source_service.save(&user_ns, source).await?;
    if source_became_available {
        invalidate_shelf_book_source_caches(state, &user_ns).await?;
    }
    Ok(ApiResponse::ok(serde_json::json!({"saved": true})))
}

/// `save_book_source` 的 Tauri 入口: 只是 core 的薄壳。
#[tauri::command]
pub async fn save_book_source(
    state: tauri::State<'_, AppState>,
    req: serde_json::Value,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    save_book_source_core(&state, req).await
}

/// `save_book_sources` 的共享实现 (Tauri command 与 Web HTTP handler 共用)。
pub async fn save_book_sources_core(
    state: &AppState,
    req: serde_json::Value,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let sources = extract_sources(req)?;
    if sources.is_empty() {
        return Err(AppError::BadRequest("empty book sources".to_string()));
    }
    let existing_sources = state
        .book_source_service
        .list(&user_ns)
        .await?
        .into_iter()
        .map(|source| (source.book_source_url.clone(), source))
        .collect::<HashMap<_, _>>();
    let has_new_available_source = sources
        .iter()
        .any(|source| source_became_available(existing_sources.get(&source.book_source_url), source));
    let count = sources.len();
    let save_result = state
        .book_source_service
        .save_many(&user_ns, sources)
        .await;
    if has_new_available_source {
        // save_many 是"尽力写入"(并发提交, 任一失败仍继续其余写入), 因此返回 Err 时
        // **可能已有部分源入库**。缓存失效必须照常执行, 否则换源结果与刚写入的源
        // 不一致。用 `?` 直接返回会跳过这一步, 留下已入库但缓存陈旧的源。
        let invalidate_result = invalidate_shelf_book_source_caches(state, &user_ns).await;
        // 保存错误优先上报(它更关键), 但不能因此丢掉缓存失效的错误。
        save_result?;
        invalidate_result?;
    } else {
        save_result?;
    }
    Ok(ApiResponse::ok(
        serde_json::json!({"saved": true, "count": count}),
    ))
}

/// `save_book_sources` 的 Tauri 入口: 只是 core 的薄壳。
#[tauri::command]
pub async fn save_book_sources(
    state: tauri::State<'_, AppState>,
    req: serde_json::Value,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    save_book_sources_core(&state, req).await
}

/// `get_book_source` 的共享实现 (Tauri command 与 Web HTTP handler 共用)。
pub async fn get_book_source_core(
    state: &AppState,
    req: BookSourceUrlParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let url = req
        .book_source_url
        .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
    let source = state
        .book_source_service
        .get(&user_ns, &url)
        .await?
        .ok_or_else(|| AppError::NotFound("bookSource not found".to_string()))?;
    Ok(ApiResponse::ok(
        serde_json::to_value(source).unwrap_or_default(),
    ))
}

/// `get_book_source` 的 Tauri 入口: 只是 core 的薄壳。
#[tauri::command]
pub async fn get_book_source(
    state: tauri::State<'_, AppState>,
    req: BookSourceUrlParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    get_book_source_core(&state, req).await
}

/// `get_book_sources` 的共享实现 (Tauri command 与 Web HTTP handler 共用)。
pub async fn get_book_sources_core(
    state: &AppState,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let list = state.book_source_service.list(&user_ns).await?;
    Ok(ApiResponse::ok(
        serde_json::to_value(list).unwrap_or_default(),
    ))
}

/// `get_book_sources` 的 Tauri 入口: 只是 core 的薄壳。
#[tauri::command]
pub async fn get_book_sources(
    state: tauri::State<'_, AppState>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    get_book_sources_core(&state).await
}

#[tauri::command]
pub async fn get_default_book_source_owner(
    _state: tauri::State<'_, AppState>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    // Single-user desktop: no default-source ownership model.
    Ok(ApiResponse::ok(serde_json::json!({ "username": null })))
}

#[tauri::command]
pub async fn pin_book_source(
    state: tauri::State<'_, AppState>,
    req: BookSourceUrlParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let url = req
        .book_source_url
        .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
    state.book_source_service.pin(&user_ns, &url).await?;
    Ok(ApiResponse::ok(serde_json::json!({ "success": true })))
}

#[tauri::command]
pub async fn unpin_book_source(
    state: tauri::State<'_, AppState>,
    req: BookSourceUrlParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let url = req
        .book_source_url
        .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
    state.book_source_service.unpin(&user_ns, &url).await?;
    Ok(ApiResponse::ok(serde_json::json!({ "success": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSourceLoginParam {
    pub book_source_url: Option<String>,
    pub action: Option<String>,
    pub values: Option<serde_json::Map<String, serde_json::Value>>,
}

#[tauri::command]
pub async fn login_book_source(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    req: BookSourceLoginParam,
    on_browser: tauri::ipc::Channel<crate::service::book_service::ShowBrowserRequest>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let url = req
        .book_source_url
        .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
    let source = state
        .book_source_service
        .get(&user_ns, &url)
        .await?
        .ok_or_else(|| AppError::NotFound("bookSource not found".to_string()))?;

    // 登录脚本执行前先同步已打开的登录窗口 Cookie（对应手机端 onPageFinished 的 Cookie 回收）。
    // 不能在 WebView2 事件回调里调用 cookies()，会重入消息泵导致窗口未响应。
    sync_login_window_cookies(&app, &state.book_service, &source.book_source_url).await;

    let handler: crate::service::source_browser::BrowserHandler =
        crate::service::source_browser::BrowserHandler::interactive(move |request| {
            on_browser.send(request).map_err(|err| err.to_string())
        });
    let mut result = state.book_service.run_source_login_with_browser(&source, req.action, req.values, Some(handler)).await?;
    let login_session = state
        .book_service
        .create_source_login_session(&source.book_source_url)
        .await;
    if let Some(object) = result.as_object_mut() {
        object.insert(
            "loginSession".to_string(),
            serde_json::Value::String(login_session),
        );
    }
    Ok(ApiResponse::ok(result))
}

#[derive(Clone, Default)]
pub(crate) struct SourceWindowProfile {
    user_agent: Option<String>,
    headers: Vec<(String, String)>,
}

/// 求值书源 `header`（含 `@js:` / `<js>`），得到与普通请求一致的 UA 和导航请求头。
/// Cloudflare 的 `cf_clearance` 绑定 UA，窗口与 HTTP 请求必须使用同一套请求头。
fn source_window_profile_from_source(source: &crate::model::book_source::BookSource) -> SourceWindowProfile {
    let spec = crate::parser::js::with_source(source, || {
        crate::crawler::url_analyzer::source_header_spec(source)
    });
    let Ok(spec) = spec else {
        return SourceWindowProfile::default();
    };
    let user_agent = spec
        .headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("user-agent"))
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let headers = background_navigation_headers(&spec.headers);
    SourceWindowProfile { user_agent, headers }
}

async fn source_window_profile(
    source_service: &Arc<crate::service::book_source_service::BookSourceService>,
    book_source_url: Option<&str>,
) -> SourceWindowProfile {
    let Some(url) = book_source_url.map(str::trim).filter(|url| !url.is_empty()) else {
        return SourceWindowProfile::default();
    };
    let Some(source) = source_service.get("default", url).await.ok().flatten() else {
        return SourceWindowProfile::default();
    };
    source_window_profile_from_source(&source)
}

/// 创建交互命令使用的浏览器桥，统一处理验证弹窗与后台网页请求。
pub(crate) fn source_browser_handler(
    app: tauri::AppHandle,
    service: Arc<crate::service::book_service::BookService>,
    source_service: Arc<crate::service::book_source_service::BookSourceService>,
    allow_visible_verification: bool,
) -> crate::service::source_browser::BrowserHandler {
    let allow_visible_verification =
        allow_visible_verification && service.auto_source_verification_enabled();
    let handler = crate::service::source_browser::BrowserHandler::interactive(
        move |request: crate::service::book_service::ShowBrowserRequest| {
            let request = match normalize_awaited_browser_request(request) {
                Ok(request) => request,
                Err(error) => return Err(error),
            };
            if request.headless {
                let panel_id = match request.await_panel_id.clone() {
                    Some(panel_id) => panel_id,
                    None => return Err("后台网页请求缺少等待标识".to_string()),
                };
                let app = app.clone();
                let service = Arc::clone(&service);
                let source_service = Arc::clone(&source_service);
                tauri::async_runtime::spawn(async move {
                    let profile = source_window_profile(
                        &source_service,
                        request.book_source_url.as_deref(),
                    )
                    .await;
                    let window_ua = request
                        .headers
                        .iter()
                        .find(|(name, _)| name.eq_ignore_ascii_case("user-agent"))
                        .map(|(_, value)| value.clone())
                        .filter(|value| !value.trim().is_empty())
                        .or(profile.user_agent);
                    if let Err(error) =
                        open_background_window_impl(app, service, request, window_ua).await
                    {
                        tracing::warn!(%error, "打开书源后台网页失败");
                        crate::service::source_browser::cancel_browser(&panel_id);
                    }
                });
                return Ok(());
            }
            let Some(await_panel_id) = request.await_panel_id.clone() else {
                // `java.startBrowser` 不等待结果，直接打开书源窗口。
                let app = app.clone();
                let service = Arc::clone(&service);
                let source_service = Arc::clone(&source_service);
                let label = "source-link".to_string();
                tauri::async_runtime::spawn(async move {
                    let window_profile =
                        source_window_profile(&source_service, request.book_source_url.as_deref())
                            .await;
                    let html = request.html.clone();
                    let preload_js = request.preload_js.clone();
                    if let Err(error) = open_external_window_impl(
                        app,
                        service,
                        request.url,
                        request.title,
                        request.book_source_url,
                        None,
                        window_profile,
                        label,
                        None,
                        html,
                        preload_js,
                    )
                    .await
                    {
                        tracing::warn!(%error, "打开书源网页窗口失败");
                    }
                });
                return Ok(());
            };
            let source_url = request
                .book_source_url
                .as_deref()
                .unwrap_or(request.url.as_str());
            let flight_key = verification_flight_key(source_url, &request.url);
            match crate::service::source_browser::join_verification_flight(
                &flight_key,
                &await_panel_id,
                &request.url,
            ) {
                crate::service::source_browser::VerificationFlightJoin::Wait => Ok(()),
                crate::service::source_browser::VerificationFlightJoin::Ready => {
                    crate::service::source_browser::complete_external_window_page(
                        &await_panel_id,
                        &request.url,
                        "",
                    );
                    Ok(())
                }
                crate::service::source_browser::VerificationFlightJoin::Failed(error) => {
                    crate::service::source_browser::fail_browser(&await_panel_id, error);
                    Ok(())
                }
                crate::service::source_browser::VerificationFlightJoin::Start(flight) => {
                    let app = app.clone();
                    let service = Arc::clone(&service);
                    let source_service = Arc::clone(&source_service);
                    let label = format!(
                        "source-verify-{}",
                        uuid::Uuid::new_v4().simple().to_string()
                    );
                    tauri::async_runtime::spawn(async move {
                        let window_profile = source_window_profile(
                            &source_service,
                            request.book_source_url.as_deref(),
                        )
                        .await;
                        let html = request.html.clone();
                        let preload_js = request.preload_js.clone();
                        if let Err(error) = open_external_window_impl(
                            app,
                            service,
                            request.url,
                            request.title,
                            request.book_source_url,
                            request.await_panel_id,
                            window_profile,
                            label,
                            Some(flight.clone()),
                            html,
                            preload_js,
                        )
                        .await
                        {
                            tracing::warn!(%error, "打开书源验证窗口失败");
                            crate::service::source_browser::finish_verification_flight(
                                flight,
                                Err(format!("打开书源验证窗口失败: {error}")),
                            );
                        }
                    });
                    Ok(())
                }
            }
        },
    );
    if allow_visible_verification {
        handler
    } else {
        handler.background_only()
    }
}

/// 将没有面板宿主的 `await_browser` 请求转为独立窗口等待。
fn normalize_awaited_browser_request(
    mut request: crate::service::book_service::ShowBrowserRequest,
) -> Result<crate::service::book_service::ShowBrowserRequest, String> {
    if request.await_result && request.await_panel_id.is_none() {
        let panel_id = request
            .panel_id
            .clone()
            .ok_or_else(|| "等待网页结果时缺少面板标识".to_string())?;
        // 取回已缓存的内联 HTML，按文档方式加载。
        if request.html.is_none() {
            if let Some(entry) =
                crate::service::book_service::get_source_panel(&panel_id)
            {
                if !entry.html.is_empty() {
                    request.html = Some(entry.html);
                }
                if request.preload_js.is_none() {
                    request.preload_js = entry.preload_js;
                }
            }
        }
        request.await_panel_id = Some(panel_id);
        request.external_window = true;
    }
    Ok(request)
}

fn verification_flight_key(source_url: &str, request_url: &str) -> String {
    let source_key = crate::util::text::normalize_source_url(source_url.trim());
    for raw in [source_url, request_url] {
        if let Ok(parsed) = url::Url::parse(raw.trim()) {
            if let Some(host) = parsed.host_str() {
                return format!(
                    "{}\u{1}{}",
                    source_key,
                    crate::service::book_service::cookie_site_root(host)
                );
            }
        }
    }
    source_key
}

/// 把独立登录窗口当前的 Cookie 同步进书源 jar（若窗口存在）。
///
/// 只能在**非 WebView2 事件回调**的上下文里调用，见 `login_book_source` 的说明。
async fn sync_login_window_cookies(
    app: &tauri::AppHandle,
    service: &Arc<crate::service::book_service::BookService>,
    source_url: &str,
) {
    use tauri::Manager;
    // 与 `open_external_window` 用的是同一个窗口标签。
    let Some(window) = app.get_webview_window("source-link") else {
        return;
    };
    let page_url = window.url().ok().map(|url| url.to_string());
    let cookies = match page_url
        .as_deref()
        .and_then(|url| crate::service::webview_cookies::read_for_url(&window, url).ok())
        .or_else(|| crate::service::webview_cookies::read_all(&window).ok())
    {
        Some(cookies) => cookies,
        None => {
            tracing::debug!("读取登录窗口 Cookie 失败（窗口可能已关闭）");
            return;
        }
    };
    if cookies.is_empty() {
        return;
    }
    match service
        .set_source_window_cookies(source_url, page_url.as_deref(), &cookies)
        .await
    {
        Ok(0) => {}
        Ok(count) => tracing::info!(count, "已把登录窗口 Cookie 同步到书源"),
        Err(err) => tracing::warn!(%err, "同步登录窗口 Cookie 失败"),
    }
}

#[tauri::command]
pub fn close_source_panel(panel_id: String) {
    crate::service::source_browser::cancel_browser(&panel_id);
    crate::service::book_service::remove_source_panel(&panel_id);
}

/// 移动端 UA 时独立窗口的宽度（CSS px）与最小高度。
const MOBILE_WINDOW_WIDTH: f64 = 420.0;
const MOBILE_WINDOW_HEIGHT: f64 = 760.0;

/// 判断 User-Agent 是否属于移动端，决定独立窗口是否按手机尺寸与视口渲染。
fn is_mobile_user_agent(ua: &str) -> bool {
    let ua = ua.to_ascii_lowercase();
    ua.contains("mobile")
        || ua.contains("android")
        || ua.contains("iphone")
        || ua.contains("ipad")
}

/// 移动端视口修正脚本：把固定宽度的 viewport 改为 device-width，并放开被锁死的纵向滚动。
fn mobile_viewport_script() -> &'static str {
    r##"
(function () {
  if (window.__readerMobileViewport) return;
  window.__readerMobileViewport = true;

  // 1) viewport：把任何固定宽度改成 device-width。
  function fixViewport() {
    var head = document.head || document.documentElement;
    if (!head) return;
    var meta = document.querySelector('meta[name="viewport"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'viewport';
      head.appendChild(meta);
    }
    var content = meta.getAttribute('content') || '';
    // 只改「显式固定宽度」的写法；`width=device-width` 保持原样。
    if (/width\s*=\s*\d+/.test(content) || content === '') {
      meta.setAttribute(
        'content',
        'width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover'
      );
    }
  }

  // 2) 滚动：文档比视口高、却滑不动时放开 overflow。
  function unlockScroll() {
    var doc = document.documentElement;
    var body = document.body;
    if (!doc || !body) return;
    var viewportH = window.innerHeight || doc.clientHeight || 0;
    var contentH = Math.max(doc.scrollHeight || 0, body.scrollHeight || 0);
    if (contentH <= viewportH + 24) return; // 本来就不用滚
    var canScroll = (doc.scrollHeight - doc.clientHeight) > 24;
    if (canScroll) return; // 已经能滚
    var style = doc.style;
    if (getComputedStyle(doc).overflowY === 'hidden') style.overflowY = 'auto';
    if (getComputedStyle(body).overflowY === 'hidden') body.style.overflowY = 'auto';
    // 有些站把高度钉死在 body 上，一并放开（只动 height，不动其它布局属性）。
    if (getComputedStyle(body).height === viewportH + 'px') {
      body.style.height = 'auto';
      body.style.minHeight = viewportH + 'px';
    }
  }

  function run() {
    try { fixViewport(); } catch (e) {}
    try { unlockScroll(); } catch (e2) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true });
  } else {
    run();
  }
  // SPA 会在路由切换后重建 DOM，多跑几次；开销可忽略。
  window.addEventListener('load', run, { once: true });
  setTimeout(run, 600);
  setTimeout(run, 1800);
})();
"##
}

/// 独立窗口顶部的加载进度条，避免慢站点首屏空白像卡死。
fn external_window_progress_script() -> &'static str {
    r##"
(function () {
  if (window.__readerLoadProgress) return;
  window.__readerLoadProgress = true;
  function build() {
    if (!document.documentElement) return null;
    var wrap = document.createElement('div');
    wrap.id = '__reader-load-progress';
    wrap.style.cssText = 'position:fixed;left:0;top:0;right:0;z-index:2147483647;pointer-events:none;font:13px/1.5 system-ui,-apple-system,sans-serif';
    var track = document.createElement('div');
    track.style.cssText = 'height:3px;background:rgba(197,111,53,0.18);overflow:hidden';
    var bar = document.createElement('div');
    bar.style.cssText = 'height:100%;width:12%;background:#c56f35;transition:width .35s ease-out;border-radius:0 2px 2px 0';
    track.appendChild(bar);
    wrap.appendChild(track);
    var tip = document.createElement('div');
    tip.textContent = '\u6b63\u5728\u52a0\u8f7d\u2026';
    tip.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);color:#8a8f94;background:rgba(21,23,25,0.72);padding:8px 16px;border-radius:8px;white-space:nowrap';
    wrap.appendChild(tip);
    document.documentElement.appendChild(wrap);
    return { wrap: wrap, bar: bar };
  }
  var parts = build();
  if (!parts) return;
  var pct = 12;
  var timer = setInterval(function () {
    pct += Math.max(0.8, (90 - pct) * 0.09);
    if (pct > 90) pct = 90;
    parts.bar.style.width = pct + '%';
  }, 260);
  function done() {
    clearInterval(timer);
    parts.bar.style.width = '100%';
    setTimeout(function () {
      parts.wrap.style.transition = 'opacity .25s ease-out';
      parts.wrap.style.opacity = '0';
      setTimeout(function () { parts.wrap.remove(); }, 260);
    }, 180);
  }
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    done();
  } else {
    document.addEventListener('DOMContentLoaded', done, { once: true });
    setTimeout(done, 25000);
  }
})();
"##
}

#[tauri::command]
pub async fn open_external_window(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    url: String,
    title: Option<String>,
    book_source_url: Option<String>,
    // 等待确认的标识。非空表示这个窗口是 `startBrowserAwait` 打开的：
    // 关闭时必须回传「已完成」，唤醒后端阻塞中的书源脚本。
    await_panel_id: Option<String>,
) -> Result<ApiResponse<()>, AppError> {
    let window_profile =
        source_window_profile(&state.book_source_service, book_source_url.as_deref()).await;
    open_external_window_impl(
        app,
        Arc::clone(&state.book_service),
        url,
        title,
        book_source_url,
        await_panel_id,
        window_profile,
        "source-link".to_string(),
        None,
        None,
        None,
    )
    .await?;
    Ok(ApiResponse::ok(()))
}

#[derive(Clone)]
struct ExternalWindowCapture {
    service: Arc<crate::service::book_service::BookService>,
    source_url: String,
    watched: tauri::WebviewWindow,
    page_url_override: Option<String>,
    wake_slot: Arc<std::sync::Mutex<Option<String>>>,
    session_resolved: Arc<std::sync::atomic::AtomicBool>,
    handled: Arc<std::sync::atomic::AtomicBool>,
    window_cookie_baseline: Arc<Vec<crate::service::webview_cookies::CookieRecord>>,
    jar_cookie_baseline: Arc<Vec<crate::service::webview_cookies::CookieRecord>>,
    verification_flight: Option<crate::service::source_browser::VerificationFlight>,
}

impl ExternalWindowCapture {
    /// 关窗时读取 Cookie 和页面状态，写回会话后唤醒等待方并销毁窗口。
    fn begin(&self) {
        use std::sync::atomic::Ordering::SeqCst;
        if self.handled.swap(true, SeqCst) {
            return;
        }

        // 关闭前读取页面 URL 和 Cookie。
        let page_url_for_close = self.page_url_override.clone().unwrap_or_else(|| {
            self.watched
                .url()
                .map(|u| u.to_string())
                .unwrap_or_default()
        });
        let cookies = match crate::service::webview_cookies::read_for_url(
            &self.watched,
            &page_url_for_close,
        )
        .or_else(|_| crate::service::webview_cookies::read_all(&self.watched))
        {
            Ok(cookies) => std::sync::Arc::new(cookies),
            Err(err) => {
                tracing::warn!(%err, "读取登录窗口 Cookie 失败");
                self.session_resolved.store(true, SeqCst);
                let _ = self.watched.destroy();
                if let Some(flight) = self.verification_flight.clone() {
                    crate::service::source_browser::finish_verification_flight(
                        flight,
                        Err("读取验证窗口 Cookie 失败".to_string()),
                    );
                } else if let Some(panel_id) = self
                    .wake_slot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take()
                {
                    crate::service::source_browser::cancel_browser(&panel_id);
                }
                return;
            }
        };

        let service_for_read = Arc::clone(&self.service);
        let target_for_read = self.source_url.clone();
        let closing = self.watched.clone();
        let cookies_for_read = std::sync::Arc::clone(&cookies);
        let wake_for_read = std::sync::Arc::clone(&self.wake_slot);
        let window_before_for_read = std::sync::Arc::clone(&self.window_cookie_baseline);
        let jar_before_for_read = std::sync::Arc::clone(&self.jar_cookie_baseline);
        let page_url_for_async = page_url_for_close.clone();
        let flight_for_read = self.verification_flight.clone();
        let resolved_for_read = std::sync::Arc::clone(&self.session_resolved);
        let spawned = crate::service::webview_cookies::read_window_state_async(
            &self.watched,
            move |page_state| {
                if resolved_for_read.swap(true, SeqCst) {
                    return;
                }
                // 使用 destroy 避免再次触发 CloseRequested。
                let _ = closing.destroy();
                let cookies = std::sync::Arc::try_unwrap(cookies_for_read)
                    .unwrap_or_else(|shared| shared.as_ref().clone());
                let page_url = page_url_for_async.clone();
                let wake = wake_for_read
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take()
                    .map(|panel_id| (panel_id, page_url.clone()));
                persist_window_session(
                    service_for_read,
                    target_for_read,
                    page_url,
                    cookies,
                    window_before_for_read.as_ref().clone(),
                    jar_before_for_read.as_ref().clone(),
                    page_state,
                    wake,
                    flight_for_read,
                );
            },
        );
        if let Err(err) = spawned {
            tracing::warn!(%err, "读取登录窗口页面状态失败");
            self.session_resolved.store(true, SeqCst);
            let _ = self.watched.destroy();
            let page_url = page_url_for_close;
            let fallback = std::sync::Arc::try_unwrap(cookies)
                .unwrap_or_else(|shared| shared.as_ref().clone());
            let wake = self
                .wake_slot
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take()
                .map(|panel_id| (panel_id, page_url.clone()));
            persist_window_session(
                Arc::clone(&self.service),
                self.source_url.clone(),
                page_url,
                fallback,
                self.window_cookie_baseline.as_ref().clone(),
                self.jar_cookie_baseline.as_ref().clone(),
                crate::service::webview_cookies::WindowPageState::default(),
                wake,
                self.verification_flight.clone(),
            );
        } else {
            let timeout_resolved = std::sync::Arc::clone(&self.session_resolved);
            let timeout_window = self.watched.clone();
            let timeout_flight = self.verification_flight.clone();
            let timeout_wake_slot = std::sync::Arc::clone(&self.wake_slot);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                if timeout_resolved.swap(true, SeqCst) {
                    return;
                }
                let _ = timeout_window.destroy();
                if let Some(flight) = timeout_flight {
                    crate::service::source_browser::finish_verification_flight(
                        flight,
                        Err("关闭验证窗口时读取页面状态超时，请重新打开验证".to_string()),
                    );
                } else if let Some(panel_id) = timeout_wake_slot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take()
                {
                    crate::service::source_browser::cancel_browser(&panel_id);
                }
            });
        }
    }
}

pub(crate) async fn open_external_window_impl(
    app: tauri::AppHandle,
    service: Arc<crate::service::book_service::BookService>,
    url: String,
    title: Option<String>,
    book_source_url: Option<String>,
    await_panel_id: Option<String>,
    window_profile: SourceWindowProfile,
    window_label: String,
    verification_flight: Option<crate::service::source_browser::VerificationFlight>,
    html: Option<String>,
    preload_js: Option<String>,
) -> Result<(), AppError> {
    use tauri::Manager;

    let _window_gate = EXTERNAL_WINDOW_GATE.lock().await;

    // 去掉 URL 附加配置后再解析。
    let url = crate::crawler::url_analyzer::split_url_options(&url).0.trim().to_string();
    let parsed = url::Url::parse(&url)
        .map_err(|_| AppError::BadRequest(format!("无效的网址: {url}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::BadRequest("只能打开网页地址".into()));
    }
    if let Some(source_url) = book_source_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        service.trust_source_window_host(source_url, &url).await;
    }
    let html_document = html.as_deref().is_some();
    let navigation_url = match html.as_deref() {
        Some(markup) => background_html_data_url(markup, &url)?,
        None => parsed.clone(),
    };

    // 复用同一个窗口标签：连续点多个链接时只保留最新的那个，不堆窗口。
    let label = window_label.as_str();
    if let Some(existing) = app.get_webview_window(label) {
        // 等待旧 WebView2 销毁后再创建新窗口，避免两套渲染进程和会话回收
        // 同时进行。超时则让本次调用失败，绝不再叠一个同名窗口。
        let _ = existing.close();
        for _ in 0..20 {
            if app.get_webview_window(label).is_none() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        if app.get_webview_window(label).is_some() {
            return Err(AppError::BadRequest(
                "上一个书源网页窗口尚未关闭，请稍后重试".to_string(),
            ));
        }
    }

    // 窗口需使用书源自己的 UA，确保 Cloudflare 按 UA 绑定的 Cookie 可用。
    let SourceWindowProfile {
        user_agent: window_ua,
        headers: window_headers,
    } = window_profile;
    let is_mobile_ua = window_ua.as_deref().is_some_and(is_mobile_user_agent);

    // 尺寸按主窗口算：比它小一点，用户能看出这是「子窗口」。
    let mut width = 900.0_f64;
    let mut height = 700.0_f64;
    let mut x = None;
    let mut y = None;
    if let Some(main) = app.get_webview_window("main") {
        if let Ok(size) = main.inner_size() {
            let scale = main.scale_factor().unwrap_or(1.0);
            let logical_w = size.width as f64 / scale;
            let logical_h = size.height as f64 / scale;
            // 92% 且不超过 1200×900：大屏上不铺满，小屏上留出边距。
            width = (logical_w * 0.92).clamp(560.0, 1200.0);
            height = (logical_h * 0.92).clamp(420.0, 900.0);
        }
    }
    if is_mobile_ua {
        // 移动 UA 使用手机宽度窗口，避免 H5 页面按桌面宽度排版后显示不全。
        width = width.min(MOBILE_WINDOW_WIDTH);
        height = height.max(MOBILE_WINDOW_HEIGHT);
    }
    if let Some(main) = app.get_webview_window("main") {
        if let (Ok(pos), Ok(size), Ok(scale)) =
            (main.outer_position(), main.inner_size(), main.scale_factor())
        {
            let logical_x = pos.x as f64 / scale;
            let logical_y = pos.y as f64 / scale;
            let logical_w = size.width as f64 / scale;
            let logical_h = size.height as f64 / scale;
            // 相对主窗口居中（用最终尺寸，收窄后也居中）。
            x = Some(logical_x + (logical_w - width) / 2.0);
            y = Some(logical_y + (logical_h - height) / 2.0 - 20.0);
        }
    }

    // 先建 about:blank 窗口，注入 Cookie 后再导航，对应 legado 先 applyToWebView 再 loadUrl。
    let blank_url = url::Url::parse("about:blank").expect("about:blank is a valid URL");
    let mut builder =
        tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External(blank_url))
            .title(title.unwrap_or_else(|| "书源网页".to_string()))
            .inner_size(width, height)
            .min_inner_size(420.0, 320.0)
            // 窗口底色取应用深色背景，避免 WebView2 首帧的白闪。
            .background_color(tauri::webview::Color(21, 23, 25, 255))
            // 加载进度条：文档创建时就挂上，慢站点也不会看起来像卡死。
            .initialization_script(external_window_progress_script());

    // 应用前面取到的书源 UA（移动 UA 同时注入视口修正脚本）。
    if let Some(ua) = window_ua {
        builder = builder.user_agent(&ua);
        if is_mobile_ua {
            builder = builder.initialization_script(mobile_viewport_script());
        }
    }
    if let Some(script) = preload_js.filter(|value| !value.trim().is_empty()) {
        builder = builder.initialization_script(script);
    }

    // target="_blank" 链接在当前窗口内导航，避免被交给系统浏览器。
    {
        let app_for_links = app.clone();
        let label_for_links = label.to_string();
        builder = builder.on_new_window(move |target, _features| {
            if matches!(target.scheme(), "http" | "https") {
                if let Some(window) = app_for_links.get_webview_window(&label_for_links) {
                    let _ = window.navigate(target);
                }
            }
            tauri::webview::NewWindowResponse::Deny
        });
    }

    // 非网页 scheme（`weixin://`、`alipays://`、`magnet:` 等）留给系统处理，
    // 否则 WebView2 会当成未知协议报错。网页内的导航一律放行 —— 这个窗口
    // 的用途就是让人浏览上游站点。
    builder = builder.on_navigation(|target| {
        matches!(
            target.scheme(),
            "http" | "https" | "about" | "data" | "blob" | "javascript"
        )
    });
    if let Some(source_url) = book_source_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
    {
        let service_for_page = Arc::clone(&service);
        builder = builder.on_page_load(move |_window, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            let page_url = payload.url().to_string();
            if !matches!(payload.url().scheme(), "http" | "https") {
                return;
            }
            let service = Arc::clone(&service_for_page);
            let source_url = source_url.clone();
            tauri::async_runtime::spawn(async move {
                // 页面可能经过 301 换域，记录实际加载到的站点供关窗时回收 Cookie。
                service.trust_source_window_host(&source_url, &page_url).await;
            });
        });
    }
    if let (Some(x), Some(y)) = (x, y) {
        builder = builder.position(x, y);
    }
    let window = builder
        .build()
        .map_err(|err| AppError::BadRequest(format!("打开窗口失败: {err}")))?;

    // 把书源 jar 里已有的 Cookie 注入窗口（对应 legado 的 applyToWebView）。
    // 必须在设置好 UA 之后、页面开始请求之前写入；同时记录基线供关窗时增量回写。
    let mut window_cookie_baseline: Vec<crate::service::webview_cookies::CookieRecord> = Vec::new();
    let mut jar_cookie_baseline: Vec<crate::service::webview_cookies::CookieRecord> = Vec::new();
    if let Some(source_url) = book_source_url.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        // 外站链接不注入书源会话；书源实际跳转过的域名允许注入。
        if service.source_window_allows_url(source_url, &url).await {
            let existing = service
                .source_session_cookies(source_url, &url)
                .await
                .unwrap_or_default();
            jar_cookie_baseline = existing.clone();
            if !existing.is_empty() {
                match crate::service::webview_cookies::write_into_window(&window, &existing) {
                    Ok(count) => tracing::debug!(count, "已把书源 Cookie 注入验证窗口"),
                    Err(err) => tracing::debug!(%err, "向验证窗口注入 Cookie 失败"),
                }
            }
            window_cookie_baseline =
                crate::service::webview_cookies::read_all(&window).unwrap_or_default();
        }
    }
    let window_cookie_baseline = Arc::new(window_cookie_baseline);
    let jar_cookie_baseline = Arc::new(jar_cookie_baseline);

    // Cookie 注入完成后再发起真正的导航；外部网页同时带上与书源请求一致的请求头。
    let navigation_target = navigation_url.to_string();
    let navigation_result = if !html_document && !window_headers.is_empty() {
        #[cfg(windows)]
        {
            navigate_window_with_headers(&window, navigation_target, window_headers).await
        }
        #[cfg(not(windows))]
        {
            let _ = window_headers;
            window
                .navigate(navigation_url)
                .map_err(|error| format!("导航书源网页失败: {error}"))
        }
    } else {
        window
            .navigate(navigation_url)
            .map_err(|error| format!("导航书源网页失败: {error}"))
    };
    if let Err(error) = navigation_result {
        let _ = window.destroy();
        return Err(AppError::BadRequest(error));
    }

    // `startBrowserAwait` 打开的窗口需在 Cookie 写回后再唤醒，避免脚本读到旧 Cookie。
    let wake_on_close = await_panel_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    // 兜底：不回收 Cookie（没传书源地址）时，关窗就唤醒。
    if let Some(panel_id) = wake_on_close.clone().filter(|_| {
        book_source_url.as_deref().map(str::trim).unwrap_or("").is_empty()
    }) {
        let watched = window.clone();
        let notified = Arc::new(std::sync::atomic::AtomicBool::new(false));
        window.on_window_event(move |event| {
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            if notified.swap(true, std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            let url = watched.url().map(|u| u.to_string()).unwrap_or_default();
            crate::service::source_browser::complete_external_window(&panel_id, &url);
        });
    }

    // 关闭时把窗口 Cookie 增量写回书源 jar，完成后再唤醒等待中的脚本。
    if let Some(source_url) = book_source_url.map(|value| value.trim().to_string()) {
        if !source_url.is_empty() {
            let service = Arc::clone(&service);
            let wake_slot = Arc::new(std::sync::Mutex::new(wake_on_close.clone()));
            let session_resolved =
                Arc::new(std::sync::atomic::AtomicBool::new(false));
            {
                // 窗口被非关闭路径销毁时结束等待，避免调用方永久挂起。
                let destroyed_resolved = Arc::clone(&session_resolved);
                let destroyed_flight = verification_flight.clone();
                let destroyed_wake_slot = Arc::clone(&wake_slot);
                window.on_window_event(move |event| {
                    if !matches!(event, tauri::WindowEvent::Destroyed) {
                        return;
                    }
                    if destroyed_resolved.swap(
                        true,
                        std::sync::atomic::Ordering::SeqCst,
                    ) {
                        return;
                    }
                    if let Some(flight) = destroyed_flight.clone() {
                        crate::service::source_browser::finish_verification_flight(
                            flight,
                            Err("验证窗口已关闭，页面结果未保存".to_string()),
                        );
                    } else if let Some(panel_id) = destroyed_wake_slot
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .take()
                    {
                        crate::service::source_browser::cancel_browser(&panel_id);
                    }
                });
            }
            // 异步读取页面状态期间拦截关闭，读完后由回调销毁窗口。
            let handled = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let capture = ExternalWindowCapture {
                service: Arc::clone(&service),
                source_url: source_url.clone(),
                watched: window.clone(),
                page_url_override: html_document.then(|| url.clone()),
                wake_slot: Arc::clone(&wake_slot),
                session_resolved: Arc::clone(&session_resolved),
                handled: Arc::clone(&handled),
                window_cookie_baseline: Arc::clone(&window_cookie_baseline),
                jar_cookie_baseline: Arc::clone(&jar_cookie_baseline),
                verification_flight: verification_flight.clone(),
            };
            {
                let capture_for_close = capture.clone();
                let handled_for_close = Arc::clone(&handled);
                window.on_window_event(move |event| {
                    // 页面销毁前读取 Cookie 与 localStorage，异步读取期间先阻止关闭。
                    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
                        return;
                    };
                    api.prevent_close();
                    // 重复关闭继续拦截，但不重复启动读取。
                    if handled_for_close.load(std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    capture_for_close.begin();
                });
            }
        }
    }

    Ok(())
}

#[derive(Clone, Default)]
struct BackgroundCookieBaselines {
    window: Vec<crate::service::webview_cookies::CookieRecord>,
    jar: Vec<crate::service::webview_cookies::CookieRecord>,
}

#[derive(Clone)]
struct BackgroundCaptureConfig {
    panel_id: String,
    requested_url: String,
    source_url: Option<String>,
    service: Arc<crate::service::book_service::BookService>,
    web_js: Option<String>,
    delay_ms: u64,
    html_document: bool,
    baselines: Arc<Mutex<BackgroundCookieBaselines>>,
    capture_started: Arc<AtomicBool>,
    finished: Arc<AtomicBool>,
}

#[derive(Clone)]
struct BackgroundNavigationState {
    target_url: url::Url,
    navigation_url: url::Url,
    headers: Vec<(String, String)>,
    html_document: bool,
    panel_id: String,
    ready: Arc<AtomicBool>,
    started: Arc<AtomicBool>,
    finished: Arc<AtomicBool>,
}

/// 主窗口销毁时关闭残留的后台网页窗口，避免进程无法退出。
pub fn shutdown_background_webviews(app: &tauri::AppHandle) {
    use tauri::Manager as _;
    for (label, window) in app.webview_windows() {
        if label.starts_with("source-background-") {
            let _ = window.destroy();
        }
    }
}

struct BackgroundDocument {
    url: String,
    html: String,
    challenge: bool,
    resolved: bool,
}

fn background_document_script() -> String {
    format!(
        "{}\n{}",
        crate::service::webview_cookies::CHALLENGE_DETECTION_JS,
        r#"(function () {
  try {
    var state = __readerChallengeState(true);
    var html = document.documentElement
      ? document.documentElement.outerHTML
      : ((document.body || {}).outerHTML || '');
    return JSON.stringify({
      url: String(window.location.href || ''),
      html: html,
      challenge: !!(state.failed || state.challenge),
      resolved: !state.failed
    });
  } catch (error) {
    return JSON.stringify({ url: '', html: '', challenge: true, resolved: false });
  }
})()"#
    )
}

/// 在隐藏 WebView 中执行一个 `webView:true` 请求。
/// 对应 Legado 的 `BackstageWebView`，不弹窗、不参与验证单飞。
async fn open_background_window_impl(
    app: tauri::AppHandle,
    service: Arc<crate::service::book_service::BookService>,
    request: crate::service::book_service::ShowBrowserRequest,
    window_ua: Option<String>,
) -> Result<(), AppError> {
    let panel_id = request
        .await_panel_id
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::BadRequest("后台网页请求缺少等待标识".to_string()))?;
    let requested_url = request.url.trim().to_string();
    let parsed = url::Url::parse(&requested_url)
        .map_err(|_| AppError::BadRequest(format!("无效的网址: {requested_url}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::BadRequest("后台网页只能加载 HTTP(S) 地址".to_string()));
    }

    let html_document = request.html.as_deref().is_some();
    let navigation_url = match request.html.as_deref() {
        Some(html) => background_html_data_url(html, &requested_url)?,
        None => parsed.clone(),
    };
    let navigation_headers = background_navigation_headers(&request.headers);
    let label = format!(
        "source-background-{}",
        uuid::Uuid::new_v4().simple().to_string()
    );
    let baselines = Arc::new(Mutex::new(BackgroundCookieBaselines::default()));
    let capture_started = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicBool::new(false));
    let capture = BackgroundCaptureConfig {
        panel_id: panel_id.clone(),
        requested_url: requested_url.clone(),
        source_url: request.book_source_url.clone(),
        service: Arc::clone(&service),
        web_js: request.preload_js.clone(),
        delay_ms: request.delay_ms,
        html_document,
        baselines: Arc::clone(&baselines),
        capture_started: Arc::clone(&capture_started),
        finished: Arc::clone(&finished),
    };
    let navigation = BackgroundNavigationState {
        target_url: parsed.clone(),
        navigation_url,
        headers: navigation_headers,
        html_document,
        panel_id: panel_id.clone(),
        ready: Arc::new(AtomicBool::new(false)),
        started: Arc::new(AtomicBool::new(false)),
        finished: Arc::clone(&finished),
    };
    let capture_on_load = capture.clone();
    let navigation_on_load = navigation.clone();
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::External(
            url::Url::parse("about:blank").expect("about:blank is a valid URL"),
        ),
    )
    .title("书源后台网页")
    .inner_size(1280.0, 900.0)
    .visible(false)
    .focusable(false)
    .skip_taskbar(true)
    .background_color(tauri::webview::Color(21, 23, 25, 255));

    if let Some(user_agent) = window_ua.filter(|value| !value.trim().is_empty()) {
        builder = builder.user_agent(&user_agent);
    }
    builder = builder
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_navigation(|target| {
            matches!(
                target.scheme(),
                "http" | "https" | "about" | "data" | "blob" | "javascript"
            )
        })
        .on_page_load(move |window, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if payload.url().scheme() == "about" {
                try_start_background_navigation(window, navigation_on_load.clone());
                return;
            }
            tracing::debug!(url = %payload.url(), "后台网页页面加载完成");
            start_background_capture(window, capture_on_load.clone());
        });
    let window = builder
        .build()
        .map_err(|error| AppError::BadRequest(format!("创建后台网页失败: {error}")))?;
    // 保持 WebView 控制器为可见，防止后台页面被节流。
    #[cfg(windows)]
    if let Err(error) = keep_background_webview_running(&window).await {
        tracing::warn!(%error, "保持后台网页运行状态失败");
    }
    tracing::debug!(
        %label,
        %requested_url,
        header_count = request.headers.len(),
        "已创建书源后台网页"
    );

    let timeout_window = window.clone();
    let timeout_config = capture;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BACKGROUND_WEBVIEW_TIMEOUT).await;
        if timeout_config
            .finished
            .swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        tracing::warn!(
            url = %timeout_config.requested_url,
            "书源后台网页加载超时"
        );
        crate::service::source_browser::fail_browser(
            &timeout_config.panel_id,
            "后台网页加载超时（60 秒），请检查代理或稍后重试",
        );
        let _ = timeout_window.destroy();
    });

    // 首次导航前注入书源 Cookie，并记录基线用于后续只回写变更项。
    if let Some(source_url) = request
        .book_source_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        service.trust_source_window_host(source_url, &requested_url).await;
        if service.source_window_allows_url(source_url, &requested_url).await {
            let jar_cookies = service
                .source_session_cookies(source_url, &requested_url)
                .await
                .unwrap_or_default();
            if !jar_cookies.is_empty() {
                if let Err(error) =
                    crate::service::webview_cookies::write_into_window(&window, &jar_cookies)
                {
                    tracing::debug!(%error, "向后台网页注入 Cookie 失败");
                }
            }
            let window_cookies =
                crate::service::webview_cookies::read_all(&window).unwrap_or_default();
            let mut stored = baselines.lock().unwrap_or_else(|error| error.into_inner());
            stored.jar = jar_cookies;
            stored.window = window_cookies;
        }
    }

    navigation
        .ready
        .store(true, std::sync::atomic::Ordering::SeqCst);
    // about:blank 就绪后立即触发导航，重复触发由 started 拦截。
    try_start_background_navigation(window.clone(), navigation);
    Ok(())
}

fn try_start_background_navigation(
    window: tauri::WebviewWindow,
    state: BackgroundNavigationState,
) {
    if !state.ready.load(std::sync::atomic::Ordering::SeqCst)
        || state
            .started
            .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tracing::debug!(
            url = %state.target_url,
            header_count = state.headers.len(),
            html_document = state.html_document,
            "后台网页开始导航"
        );
        let navigation = if !state.html_document && !state.headers.is_empty() {
            #[cfg(windows)]
            {
                navigate_window_with_headers(
                    &window,
                    state.target_url.to_string(),
                    state.headers.clone(),
                )
                .await
            }
            #[cfg(not(windows))]
            {
                window
                    .navigate(state.navigation_url.clone())
                    .map_err(|error| format!("导航后台网页失败: {error}"))
            }
        } else {
            window
                .navigate(state.navigation_url.clone())
                .map_err(|error| format!("导航后台网页失败: {error}"))
        };
        if let Err(error) = navigation {
            if !state
                .finished
                .swap(true, std::sync::atomic::Ordering::SeqCst)
            {
                tracing::warn!(
                    url = %state.target_url,
                    %error,
                    "书源后台网页导航失败"
                );
                crate::service::source_browser::fail_browser(&state.panel_id, error);
                let _ = window.destroy();
            }
        }
    });
}

fn background_navigation_headers(headers: &[(String, String)]) -> Vec<(String, String)> {
    headers
        .iter()
        .filter_map(|(name, value)| {
            let name = name.trim();
            let value = value.trim();
            if name.is_empty()
                || value.is_empty()
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                || value.contains(['\r', '\n'])
                || matches!(
                    name.to_ascii_lowercase().as_str(),
                    "user-agent"
                        | "host"
                        | "content-length"
                        | "cookie"
                        | "connection"
                        | "accept-encoding"
                )
            {
                return None;
            }
            Some((name.to_string(), value.to_string()))
        })
        .collect()
}

#[cfg(windows)]
async fn keep_background_webview_running(
    window: &tauri::WebviewWindow,
) -> Result<(), String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |platform| {
            let result = unsafe { platform.controller().SetIsVisible(true) }
                .map_err(|error| error.to_string());
            let _ = sender.send(result);
        })
        .map_err(|error| format!("设置后台网页运行状态失败: {error}"))?;
    tokio::time::timeout(Duration::from_secs(5), receiver)
        .await
        .map_err(|_| "设置后台网页运行状态超时".to_string())?
        .map_err(|_| "后台网页已关闭".to_string())?
}

#[cfg(windows)]
async fn navigate_window_with_headers(
    window: &tauri::WebviewWindow,
    url: String,
    headers: Vec<(String, String)>,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment9, ICoreWebView2_10,
    };
    use windows::core::{Interface, HSTRING};

    let mut header_block = String::new();
    for (name, value) in headers {
        header_block.push_str(&name);
        header_block.push_str(": ");
        header_block.push_str(&value);
        header_block.push_str("\r\n");
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |platform| {
            let result = (|| -> windows::core::Result<()> {
                let environment = platform
                    .environment()
                    .cast::<ICoreWebView2Environment9>()?;
                let controller = platform.controller();
                let webview = unsafe { controller.CoreWebView2()? };
                let url = HSTRING::from(url);
                let method = HSTRING::from("GET");
                let request_headers = HSTRING::from(header_block);
                let request = unsafe {
                    environment.CreateWebResourceRequest(
                        &url,
                        &method,
                        None,
                        &request_headers,
                    )?
                };
                let webview: ICoreWebView2_10 = webview.cast()?;
                unsafe {
                    webview.NavigateWithWebResourceRequest(&request)?;
                }
                Ok(())
            })();
            let _ = sender.send(result.map_err(|error| error.to_string()));
        })
        .map_err(|error| format!("提交网页导航失败: {error}"))?;
    tokio::time::timeout(Duration::from_secs(5), receiver)
        .await
        .map_err(|_| "提交网页导航超时".to_string())?
        .map_err(|_| "网页已关闭".to_string())?
        .map_err(|error| format!("网页携带请求头导航失败: {error}"))
}

fn background_html_data_url(html: &str, base_url: &str) -> Result<url::Url, AppError> {
    let escaped_base = base_url
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let base_tag = format!(r#"<base href="{escaped_base}">"#);
    let lower = html.to_ascii_lowercase();
    let document = if let Some(head_at) = lower.find("<head") {
        if let Some(close_rel) = lower[head_at..].find('>') {
            let insert_at = head_at + close_rel + 1;
            let mut document = String::with_capacity(html.len() + base_tag.len());
            document.push_str(&html[..insert_at]);
            document.push_str(&base_tag);
            document.push_str(&html[insert_at..]);
            document
        } else {
            format!("{base_tag}{html}")
        }
    } else {
        format!("<head>{base_tag}</head>{html}")
    };
    url::Url::parse(&format!(
        "data:text/html;charset=utf-8;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(document.as_bytes())
    ))
    .map_err(|error| AppError::BadRequest(format!("构造后台网页文档失败: {error}")))
}

fn start_background_capture(
    window: tauri::WebviewWindow,
    config: BackgroundCaptureConfig,
) {
    if config
        .capture_started
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(error) = capture_background_document(&window, &config).await {
            if !config
                .finished
                .swap(true, std::sync::atomic::Ordering::SeqCst)
            {
                tracing::warn!(
                    url = %config.requested_url,
                    %error,
                    "读取书源后台网页失败"
                );
                crate::service::source_browser::fail_browser(&config.panel_id, error);
                let _ = window.destroy();
            }
        }
    });
}

async fn capture_background_document(
    window: &tauri::WebviewWindow,
    config: &BackgroundCaptureConfig,
) -> Result<(), String> {
    let retry_intervals = [200_u64, 400, 600, 800, 1000];
    let mut retry = 0_usize;
    let initial_delay = if config.web_js.as_deref().unwrap_or("").trim().is_empty()
        && config.delay_ms == 0
    {
        900
    } else {
        100 + config.delay_ms
    };
    tokio::time::sleep(Duration::from_millis(initial_delay)).await;
    let started = std::time::Instant::now();

    loop {
        if started.elapsed() >= BACKGROUND_WEBVIEW_TIMEOUT {
            return Err("后台网页加载超时（60 秒），请检查代理或稍后重试".to_string());
        }

        // 页面跳转期间脚本可能临时失败，按退避间隔重试。
        let document = match background_document_state(window).await {
            Ok(document) => document,
            Err(error) => {
                if retry == 0 || retry % 5 == 0 {
                    tracing::debug!(
                        url = %config.requested_url,
                        %error,
                        retry,
                        "读取后台网页当前文档失败，继续重试"
                    );
                }
                let delay = retry_intervals
                    .get(retry)
                    .copied()
                    .unwrap_or_else(|| {
                        *retry_intervals.last().expect("retry intervals not empty")
                    });
                retry += 1;
                tokio::time::sleep(Duration::from_millis(delay)).await;
                continue;
            }
        };
        if retry == 0 || retry % 5 == 0 {
            tracing::debug!(
                url = %document.url,
                challenge = document.challenge,
                resolved = document.resolved,
                html_len = document.html.len(),
                retry,
                "读取后台网页当前文档"
            );
        }
        if document.resolved && !document.challenge && !document.html.trim().is_empty() {
            let body = match config
                .web_js
                .as_deref()
                .map(str::trim)
                .filter(|script| !script.is_empty())
            {
                Some(script) => match eval_background_script(window, script.to_string()).await {
                    Ok(body) => body.trim().to_string(),
                    Err(error) => {
                        if retry == 0 || retry % 5 == 0 {
                            tracing::debug!(
                                url = %config.requested_url,
                                %error,
                                retry,
                                "后台网页执行 webJs 失败，继续重试"
                            );
                        }
                        String::new()
                    }
                },
                None => document.html.clone(),
            };
            if !body.is_empty() {
                if config
                    .finished
                    .swap(true, std::sync::atomic::Ordering::SeqCst)
                {
                    return Ok(());
                }
                let page_url = if config.html_document || document.url.trim().is_empty() {
                    config.requested_url.clone()
                } else {
                    document.url.clone()
                };
                persist_background_cookies(window, config, &page_url).await;
                tracing::debug!(
                    url = %page_url,
                    body_len = body.len(),
                    "后台网页已取得可用文档"
                );
                crate::service::source_browser::complete_external_window_page(
                    &config.panel_id,
                    &page_url,
                    &body,
                );
                let _ = window.destroy();
                return Ok(());
            }
        }

        let delay = retry_intervals
            .get(retry)
            .copied()
            .unwrap_or_else(|| *retry_intervals.last().expect("retry intervals not empty"));
        retry += 1;
        tokio::time::sleep(Duration::from_millis(delay)).await;
    }
}

async fn background_document_state(
    window: &tauri::WebviewWindow,
) -> Result<BackgroundDocument, String> {
    let script = background_document_script();
    let value = eval_background_callback_value(window, &script).await?;
    Ok(BackgroundDocument {
        url: value
            .get("url")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string(),
        html: value
            .get("html")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string(),
        challenge: value
            .get("challenge")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true),
        resolved: value
            .get("resolved")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false),
    })
}

async fn eval_background_script(
    window: &tauri::WebviewWindow,
    script: String,
) -> Result<String, String> {
    match eval_background_callback_value(window, &script).await? {
        serde_json::Value::Null => Ok(String::new()),
        serde_json::Value::String(text) => Ok(text),
        value => Ok(value.to_string()),
    }
}

async fn eval_background_callback_value(
    window: &tauri::WebviewWindow,
    script: &str,
) -> Result<serde_json::Value, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let sender = Arc::new(Mutex::new(Some(sender)));
    let callback_sender = Arc::clone(&sender);
    window
        .eval_with_callback(script.to_string(), move |raw| {
            if let Some(sender) = callback_sender
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .take()
            {
                let _ = sender.send(raw);
            }
        })
        .map_err(|error| format!("执行后台网页脚本失败: {error}"))?;
    let raw = tokio::time::timeout(Duration::from_secs(5), receiver)
        .await
        .map_err(|_| "执行后台网页脚本超时".to_string())?
        .map_err(|_| "后台网页已关闭".to_string())?;
    let outer: serde_json::Value =
        serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::Value::String(raw));
    Ok(match outer {
        serde_json::Value::String(serialized) => serde_json::from_str(&serialized)
            .unwrap_or(serde_json::Value::String(serialized)),
        value => value,
    })
}

async fn persist_background_cookies(
    window: &tauri::WebviewWindow,
    config: &BackgroundCaptureConfig,
    page_url: &str,
) {
    let Some(source_url) = config
        .source_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return;
    };
    if !config
        .service
        .source_window_allows_url(source_url, page_url)
        .await
    {
        return;
    }
    let cookies = crate::service::webview_cookies::read_for_url(window, page_url)
        .or_else(|_| crate::service::webview_cookies::read_all(window));
    let Ok(cookies) = cookies else {
        tracing::debug!("读取后台网页 Cookie 失败");
        return;
    };
    let (window_before, jar_before) = {
        let baselines = config
            .baselines
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        (baselines.window.clone(), baselines.jar.clone())
    };
    let updates = crate::service::webview_cookies::filter_window_cookie_updates(
        cookies,
        &window_before,
        &jar_before,
    );
    if updates.is_empty() {
        return;
    }
    match config
        .service
        .set_source_window_cookies(source_url, Some(page_url), &updates)
        .await
    {
        Ok(0) => {}
        Ok(count) => tracing::debug!(count, "已把后台网页 Cookie 写回书源"),
        Err(error) => tracing::warn!(%error, "写入后台网页 Cookie 失败"),
    }
}

/// 把独立窗口收到的 Cookie / localStorage 写回书源会话。
///
/// `wake_await` 非空时，写回**完成之后**唤醒阻塞中的书源脚本
/// （`startBrowserAwait` 的等待方）。顺序不能颠倒：脚本被唤醒后立刻
/// `java.getCookie(url)` 读 jar，早一步唤醒就会读到空会话。
fn persist_window_session(
    service: Arc<crate::service::book_service::BookService>,
    source_url: String,
    page_url: String,
    cookies: Vec<crate::service::webview_cookies::CookieRecord>,
    window_cookie_baseline: Vec<crate::service::webview_cookies::CookieRecord>,
    jar_cookie_baseline: Vec<crate::service::webview_cookies::CookieRecord>,
    page_state: crate::service::webview_cookies::WindowPageState,
    wake_await: Option<(String, String)>,
    verification_flight: Option<crate::service::source_browser::VerificationFlight>,
) {
    tauri::async_runtime::spawn(async move {
        let same_site = service.source_window_allows_url(&source_url, &page_url).await;
        // 仅在页面加载稳定且已离开挑战页时回写会话，避免写入临时 Cookie。
        let page_valid = page_state.resolved
            && page_state.ready
            && !page_state.challenge
            && !page_state.html.trim().is_empty();
        let write_session = page_valid && same_site;
        if write_session {
            if !page_state.storage.is_empty() {
                service
                    .set_source_window_storage(&source_url, &page_state.storage)
                    .await;
            }
            let cookies = crate::service::webview_cookies::filter_window_cookie_updates(
                cookies,
                &window_cookie_baseline,
                &jar_cookie_baseline,
            );
            match service
                .set_source_window_cookies(&source_url, Some(&page_url), &cookies)
                .await
            {
                Ok(0) => tracing::warn!("登录窗口未产生可写入的 Cookie"),
                Ok(count) => tracing::info!(count, "已把登录窗口的 Cookie 写回书源"),
                Err(err) => tracing::warn!(%err, "写入书源 Cookie 失败"),
            }
        } else if page_valid && !same_site {
            tracing::debug!("窗口位于外站，跳过 Cookie/localStorage 回收");
        } else if !page_state.resolved {
            tracing::warn!("读取验证窗口页面状态失败，跳过 Cookie 回写");
        } else if page_state.challenge {
            tracing::info!("验证页尚未离开 Cloudflare 挑战，跳过 Cookie 回写");
        } else {
            tracing::info!("页面正文尚未加载完成，跳过 Cookie 回写");
        }

        let outcome = if page_valid {
            // 外站跳转视为用户完成操作，但不回写外站 Cookie。
            Ok(crate::service::source_browser::BrowserPage {
                url: page_url.clone(),
                body: page_state.html,
            })
        } else {
            Err(if !page_state.resolved {
                "读取验证窗口页面状态失败，请重新关闭窗口或重试".to_string()
            } else if page_state.challenge {
                "网页验证尚未完成，请等待页面正文加载后再关闭".to_string()
            } else if !page_state.ready || page_state.html.trim().is_empty() {
                "页面正文尚未加载完成，请稍后重试".to_string()
            } else {
                "网页验证结果无效，请重新验证".to_string()
            })
        };

        // Cookie 写回后再唤醒等待方。
        if let Some(flight) = verification_flight {
            crate::service::source_browser::finish_verification_flight(flight, outcome);
        } else if let Some((panel_id, _)) = wake_await {
            match outcome {
                Ok(page) => crate::service::source_browser::complete_external_window_page(
                    &panel_id,
                    &page.url,
                    &page.body,
                ),
                Err(_) => crate::service::source_browser::cancel_browser(&panel_id),
            }
        }
    });
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetSourceCookieParam {
    pub book_source_url: Option<String>,
    pub cookie: Option<String>,
}

/// 手动导入书源登录 Cookie(如通过抓包获取的会话)。
/// Cookie 按完整书源地址隔离存储，后续仅该书源请求自动携带。
/// 存储前会用该书源做一次搜索校验,避免过期/无效 Cookie 毒化后续所有请求。
#[tauri::command]
pub async fn set_book_source_cookie(
    state: tauri::State<'_, AppState>,
    req: SetSourceCookieParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let url = req
        .book_source_url
        .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
    let cookie = req
        .cookie
        .ok_or_else(|| AppError::BadRequest("cookie required".to_string()))?
        .trim()
        .to_string();
    // 先确认书源存在
    let source = state
        .book_source_service
        .get(&user_ns, &url)
        .await?
        .ok_or_else(|| AppError::NotFound("bookSource not found".to_string()))?;
    // 存储前校验: 带 cookie 跑一次搜索, 无效/过期则拒绝写入, 避免毒化。
    // 关键词同样走 check_keyword(默认"我的"), 不用"测试"——后者在很多站点
    // 搜不到任何书, 会让"Cookie 校验失败"误报。
    let validate_keyword = source.check_keyword();
    let validated = if !cookie.is_empty() {
        state.book_service.validate_source_cookie(&user_ns, &source, &cookie, &validate_keyword).await?
    } else {
        state.book_service.clear_source_cookie(&user_ns, &source.book_source_url).await;
        false
    };

    state
        .book_service
        .set_source_cookie(&user_ns, &source.book_source_url, &cookie)
        .await?;
    Ok(ApiResponse::ok(
        serde_json::json!({ "success": true, "saved": true, "validated": validated }),
    ))
}

#[tauri::command]
pub async fn get_explore_kinds(
    state: tauri::State<'_, AppState>,
    req: ExploreKindsRequest,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";

    let source = if let Some(source) = req.book_source {
        source
    } else {
        let url = req
            .book_source_url
            .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
        state
            .book_source_service
            .get(&user_ns, &url)
            .await?
            .ok_or_else(|| AppError::NotFound("bookSource not found".to_string()))?
    };

    let info_map = req.info_map.unwrap_or_default();
    let kinds = state.book_service.explore_kinds_with_info(&source, &info_map)?;
    Ok(ApiResponse::ok(
        serde_json::to_value(kinds).unwrap_or_default(),
    ))
}

/// 执行发现页控件的 `action`（按钮点击 / 下拉选择 / 输入框防抖回调）。
///
/// action 脚本里的 `java.refreshExplore()`、`java.open(...)`、`java.searchBook(...)`
/// 会被捕获成意图标志返回，前端据此刷新分类、打开面板或发起搜索 —— 这些副作用
/// 无法在 WebView 侧凭空产生，必须由宿主执行。
#[tauri::command]
pub async fn run_explore_action(
    state: tauri::State<'_, AppState>,
    req: ExploreActionRequest,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";

    let source = if let Some(source) = req.book_source {
        source
    } else {
        let url = req
            .book_source_url
            .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
        state
            .book_source_service
            .get(&user_ns, &url)
            .await?
            .ok_or_else(|| AppError::NotFound("bookSource not found".to_string()))?
    };

    let action = req.action.trim();
    if action.is_empty() {
        return Ok(ApiResponse::ok(serde_json::json!({ "executed": false })));
    }

    let outcome = state
        .book_service
        .explore_action(&source, action, &req.info_map)?;
    Ok(ApiResponse::ok(
        serde_json::to_value(outcome).unwrap_or_default(),
    ))
}

#[tauri::command]
pub async fn test_book_sources(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    req: TestBookSourcesRequest,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";

    let requested = normalize_requested_source_urls(req.book_source_urls.as_deref())?;
    let sources = state
        .book_source_service
        .list(&user_ns)
        .await?
        .into_iter()
        .filter(|source| {
            requested
                .as_ref()
                .map(|urls| urls.contains(&normalize_source_url(&source.book_source_url)))
                .unwrap_or(true)
        })
        .collect::<Vec<_>>();

    // 上限 8: 每个源在检测过程中会有一次阻塞解析(js: 规则里还可能发起同步 HTTP),
    // 并发越高, 取消时需要收尾的在途任务越多、峰值线程也越高。12 → 8 后,
    // 取消响应更快且不会把两轮 HTTP 超时叠在一起。
    let concurrent = req.concurrent.unwrap_or(8).clamp(1, 8);
    let keyword = req.keyword.clone();
    let mark_invalid = req.mark_invalid.unwrap_or(true);
    let task_id = req.task_id.filter(|id| !id.trim().is_empty());
    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Some(id) = task_id.as_ref() {
        if let Ok(mut tasks) = SOURCE_TEST_CANCELLATIONS.lock() {
            if let Some(previous) = tasks.insert(id.clone(), cancel_flag.clone()) {
                previous.store(true, Ordering::Relaxed);
            }
        }
        emit_source_test_progress(&app, id, sources.len(), 0, 0, 0, false);
    }

    let (outcomes, cancelled) = test_sources_in_parallel(
        state.book_service.clone(),
        user_ns.to_string(),
        keyword,
        sources,
        concurrent,
        cancel_flag,
        app,
        task_id.clone(),
    )
    .await;
    if let Some(id) = task_id.as_ref() {
        if let Ok(mut tasks) = SOURCE_TEST_CANCELLATIONS.lock() {
            tasks.remove(id);
        }
    }

    // 先把要落库的源收集起来, 循环结束后一次性并发写入。
    //
    // 原实现是在这个循环里逐条 `save().await`: 取消时要收尾的已测源可能有一两百个,
    // 每次都等一次 SQL 往返, 用户点了"中止"却还要盯着界面等好几秒。改成
    // 「收集 → 并发写」后, 写库总耗时从 O(N) 次串行往返降到约一次往返的量级。
    let mut pending_saves: Vec<BookSource> = Vec::new();
    let mut results = Vec::with_capacity(outcomes.len());
    let mut marked_invalid = 0usize;
    let mut cancelled_count = 0usize;
    for (mut source, availability) in outcomes {
        // 被取消的源绝不能按结果写库: 它的 valid 是 false(未检测完),
        // 走到下面会被 set_invalid_book_source_group 误标成"失效"并保存,
        // 把一个可能完全正常的书源标坏。只如实回报, 不改分组。
        if availability.cancelled {
            cancelled_count += 1;
            results.push(TestBookSourceItem {
                book_source_url: availability.book_source_url,
                book_source_name: availability.book_source_name,
                valid: false,
                search_ok: false,
                explore_ok: false,
                keyword: availability.keyword,
                explore_url: None,
                search_error: None,
                explore_error: None,
                marked_invalid: false,
                cancelled: true,
                group: source.book_source_group,
            });
            continue;
        }

        let changed = if mark_invalid {
            set_invalid_book_source_group(&mut source, !availability.valid)
        } else {
            false
        };
        if changed {
            if !availability.valid {
                marked_invalid += 1;
            }
            pending_saves.push(source.clone());
        }

        results.push(TestBookSourceItem {
            book_source_url: availability.book_source_url,
            book_source_name: availability.book_source_name,
            valid: availability.valid,
            search_ok: availability.search_ok,
            explore_ok: availability.explore_ok,
            keyword: availability.keyword,
            explore_url: availability.explore_url,
            search_error: availability.search_error,
            explore_error: availability.explore_error,
            marked_invalid: changed && !availability.valid,
            cancelled: false,
            group: source.book_source_group,
        });
    }

    // 并发写回分组。这里**不能**在失败时立刻 `return Err`:
    // `JoinSet` 被 drop 时会 abort 所有剩余任务(tokio 的 Drop 实现是
    // `drain(|h| h.abort())`), 那样"已算好但还没落库"的源会被静默丢弃 ——
    // 用户点"中止"后本应照常写库, 结果这些源既没进 DB、又不会出现在失效列表里,
    // 连"删除失效"都删不掉, 只能重测。所以先全部写完, 再统一上报第一个错误。
    if !pending_saves.is_empty() {
        let mut writes = JoinSet::new();
        for source in pending_saves {
            let service = state.book_source_service.clone();
            let ns = user_ns.to_string();
            writes.spawn(async move { service.save(&ns, source).await });
        }
        let mut first_error: Option<AppError> = None;
        while let Some(joined) = writes.join_next().await {
            let error = match joined {
                Ok(Ok(())) => None,
                Ok(Err(err)) => Some(err),
                Err(err) => Some(AppError::Internal(anyhow::anyhow!(
                    "保存书源分组失败: {err}"
                ))),
            };
            // 只记第一个错误, 但循环继续跑完 —— 失败要上报, 其余写入不能因此中断。
            if let Some(err) = error {
                if first_error.is_none() {
                    first_error = Some(err);
                }
            }
        }
        if let Some(err) = first_error {
            return Err(err);
        }
    }

    results.sort_by(|a, b| a.book_source_name.cmp(&b.book_source_name));
    // 统计只算**已完成**的条目: 被取消的既不算有效也不算失效,
    // 否则中止会让前端看到虚高的"失效 N 个"并可能去点"删除失效"。
    let completed = results.iter().filter(|item| !item.cancelled).collect::<Vec<_>>();
    let valid = completed.iter().filter(|item| item.valid).count();
    let invalid = completed.len().saturating_sub(valid);
    let response = TestBookSourcesResponse {
        total: results.len(),
        valid,
        invalid,
        marked_invalid,
        cancelled: cancelled || cancelled_count > 0,
        cancelled_count,
        results,
    };
    Ok(ApiResponse::ok(
        serde_json::to_value(response).unwrap_or_default(),
    ))
}

#[tauri::command]
pub async fn cancel_book_source_test(
    req: CancelBookSourceTestRequest,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let cancelled = SOURCE_TEST_CANCELLATIONS
        .lock()
        .ok()
        .and_then(|tasks| tasks.get(&req.task_id).cloned())
        .map(|flag| {
            flag.store(true, Ordering::Relaxed);
            true
        })
        .unwrap_or(false);
    Ok(ApiResponse::ok(serde_json::json!({ "cancelled": cancelled })))
}

fn normalize_requested_source_urls(
    urls: Option<&[String]>,
) -> Result<Option<HashSet<String>>, AppError> {
    let Some(urls) = urls else {
        return Ok(None);
    };
    if urls.len() > MAX_TEST_SOURCE_BATCH_SIZE {
        return Err(AppError::BadRequest(format!(
            "bookSourceUrls 最多支持 {} 条",
            MAX_TEST_SOURCE_BATCH_SIZE
        )));
    }
    Ok(Some(
        urls.iter()
            .map(|url| normalize_source_url(url))
            .filter(|url| !url.is_empty())
            .collect::<HashSet<_>>(),
    ))
}

async fn test_sources_in_parallel(
    book_service: Arc<crate::service::book_service::BookService>,
    user_ns: String,
    keyword: Option<String>,
    sources: Vec<BookSource>,
    concurrent: usize,
    cancel_flag: Arc<AtomicBool>,
    app: tauri::AppHandle,
    task_id: Option<String>,
) -> (
    Vec<(
        BookSource,
        crate::service::book_service::BookSourceAvailability,
    )>,
    bool,
) {
    let total = sources.len();
    let mut pending = sources.into_iter();
    let mut tasks = JoinSet::new();

    let spawn_next = |tasks: &mut JoinSet<_>, source: BookSource| {
        let book_service = book_service.clone();
        let user_ns = user_ns.clone();
        let keyword = keyword.clone();
        // 把取消信号一路传进单源检测: 解析段在阻塞线程池里跑, 在途 HTTP 用
        // select! 包裹, 取消时 future 被 drop → 连接真断, 而不是等 30s 超时。
        let cancel = cancel_flag.clone();
        tasks.spawn(async move {
            let availability = book_service
                .test_book_source_availability_cancellable(
                    &user_ns,
                    &source,
                    keyword.as_deref(),
                    Some(&cancel),
                )
                .await;
            (source, availability)
        });
    };

    for source in pending.by_ref().take(concurrent.max(1)) {
        spawn_next(&mut tasks, source);
    }

    let mut outcomes = Vec::with_capacity(tasks.len());
    let mut valid = 0usize;
    let mut invalid = 0usize;
    let mut cancelled = false;
    while !tasks.is_empty() {
        if cancel_flag.load(Ordering::Relaxed) {
            cancelled = true;
            tasks.abort_all();
            // 取消后不再等被 abort 的任务: 它们正卡在阻塞线程池的解析段里,
            // 旧实现 `while join_next().await.is_some() {}` 会一直等到它们跑完,
            // 这正是「前端已取消、后端还在检测」的来源。这里直接丢弃句柄。
            break;
        }

        tokio::select! {
            result = tasks.join_next() => {
                if let Some(result) = result {
                    match result {
                        Ok(outcome) => {
                            // 被取消的单源不计入有效/失效: 它的结果不完整,
                            // 计进去会让"失效数"虚高并触发误标失效。
                            if !outcome.1.cancelled {
                                if outcome.1.valid { valid += 1; } else { invalid += 1; }
                            }
                            outcomes.push(outcome);
                            if let Some(id) = task_id.as_deref() {
                                emit_source_test_progress(
                                    &app,
                                    id,
                                    total,
                                    outcomes.len(),
                                    valid,
                                    invalid,
                                    false,
                                );
                            }
                            if let Some(source) = pending.next() {
                                spawn_next(&mut tasks, source);
                            }
                        }
                        Err(err) if !err.is_cancelled() => {
                            tracing::error!("book source test task failed: {err}")
                        }
                        Err(_) => {}
                    }
                }
            }
            _ = tokio::time::sleep(Duration::from_millis(100)) => {}
        }
    }

    if let Some(id) = task_id.as_deref() {
        emit_source_test_progress(
            &app,
            id,
            total,
            outcomes.len(),
            valid,
            invalid,
            cancelled,
        );
    }
    (outcomes, cancelled)
}

fn emit_source_test_progress(
    app: &tauri::AppHandle,
    task_id: &str,
    total: usize,
    completed: usize,
    valid: usize,
    invalid: usize,
    cancelled: bool,
) {
    let _ = app.emit(
        "book-source-test-progress",
        BookSourceTestProgress {
            task_id: task_id.to_string(),
            total,
            completed,
            valid,
            invalid,
            cancelled,
        },
    );
}

#[tauri::command]
pub async fn delete_invalid_book_sources(
    state: tauri::State<'_, AppState>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let sources = state.book_source_service.list(&user_ns).await?;
    let invalid_urls = sources
        .iter()
        .filter(|source| book_source_has_group(source, INVALID_BOOK_SOURCE_GROUP))
        .map(|source| source.book_source_url.clone())
        .collect::<Vec<_>>();
    // 一条 SQL 批量删除, 不再逐条 await(删几百条时那是几百次往返)。
    let deleted = state
        .book_source_service
        .delete_many(&user_ns, &invalid_urls)
        .await?;
    let invalid_url_set = invalid_urls.iter().cloned().collect::<HashSet<_>>();
    if let Err(err) = state
        .book_service
        .remove_source_candidates(&user_ns, &invalid_url_set)
        .await
    {
        tracing::warn!("清理书源候选失败(继续删除缓存): {err}");
    }
    let cache_task_books = state
        .book_service
        .books_for_sources(&user_ns, &invalid_url_set)
        .await
        .into_iter()
        .map(|book| book.book_url)
        .collect::<Vec<_>>();
    crate::api::commands::book::cancel_cache_tasks_for_books(&cache_task_books);
    state
        .book_service
        .delete_caches_for_sources(&user_ns, &invalid_url_set)
        .await;
    // 失效源删除时一并清理登录 Cookie, 避免坏 Cookie 留在内存里继续毒化。
    // 批量版只各取一次写锁(逐条调用是 3N 次锁竞争)。
    state
        .book_service
        .clear_source_cookies(&user_ns, &invalid_urls)
        .await;
    // 用 DB 实际删除行数而不是"待删列表长度": 两者不一致时前者才是真相。
    Ok(ApiResponse::ok(serde_json::json!({
        "deleted": deleted
    })))
}

/// `delete_book_source` 的共享实现 (Tauri command 与 Web HTTP handler 共用)。
pub async fn delete_book_source_core(
    state: &AppState,
    req: BookSourceUrlParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let url = req
        .book_source_url
        .ok_or_else(|| AppError::BadRequest("bookSourceUrl required".to_string()))?;
    state.book_source_service.delete(&user_ns, &url).await?;
    let removed_sources = HashSet::from([url.clone()]);
    if let Err(err) = state
        .book_service
        .remove_source_candidates(&user_ns, &removed_sources)
        .await
    {
        tracing::warn!("清理书源候选失败(继续删除缓存): {err}");
    }
    let cache_task_books = state
        .book_service
        .books_for_sources(&user_ns, &removed_sources)
        .await
        .into_iter()
        .map(|book| book.book_url)
        .collect::<Vec<_>>();
    crate::api::commands::book::cancel_cache_tasks_for_books(&cache_task_books);
    state
        .book_service
        .delete_caches_for_sources(&user_ns, &removed_sources)
        .await;
    state.book_service.clear_source_cookie(&user_ns, &url).await;
    // 书源已从库里删掉，它的会话目录之后再没有任何读取路径 —— 连目录一起回收，
    // 否则 `source-state/<md5>` 会一直攒下去。
    state.book_service.remove_source_state(&user_ns, &url).await;
    Ok(ApiResponse::ok(serde_json::json!({"deleted": true})))
}

/// `delete_book_source` 的 Tauri 入口: 只是 core 的薄壳。
#[tauri::command]
pub async fn delete_book_source(
    state: tauri::State<'_, AppState>,
    req: BookSourceUrlParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    delete_book_source_core(&state, req).await
}

/// `delete_book_sources` 的共享实现 (Tauri command 与 Web HTTP handler 共用)。
pub async fn delete_book_sources_core(
    state: &AppState,
    req: Vec<BookSourceUrlParam>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    let mut deleted_urls = HashSet::new();
    for item in req {
        if let Some(url) = item.book_source_url {
            deleted_urls.insert(url);
        }
    }
    // 与"删除失效"同样改成批量: 逐个 await 删除 + 逐个清 Cookie 是 4N 次往返/锁。
    let deleted_list = deleted_urls.iter().cloned().collect::<Vec<_>>();
    state
        .book_source_service
        .delete_many(&user_ns, &deleted_list)
        .await?;
    if let Err(err) = state
        .book_service
        .remove_source_candidates(&user_ns, &deleted_urls)
        .await
    {
        tracing::warn!("清理书源候选失败(继续删除缓存): {err}");
    }
    let cache_task_books = state
        .book_service
        .books_for_sources(&user_ns, &deleted_urls)
        .await
        .into_iter()
        .map(|book| book.book_url)
        .collect::<Vec<_>>();
    crate::api::commands::book::cancel_cache_tasks_for_books(&cache_task_books);
    state
        .book_service
        .delete_caches_for_sources(&user_ns, &deleted_urls)
        .await;
    state
        .book_service
        .clear_source_cookies(&user_ns, &deleted_list)
        .await;
    state
        .book_service
        .remove_source_states(&user_ns, &deleted_list)
        .await;
    Ok(ApiResponse::ok(serde_json::json!({"deleted": true})))
}

/// `delete_book_sources` 的 Tauri 入口: 只是 core 的薄壳。
#[tauri::command]
pub async fn delete_book_sources(
    state: tauri::State<'_, AppState>,
    req: Vec<BookSourceUrlParam>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    delete_book_sources_core(&state, req).await
}

#[tauri::command]
pub async fn delete_all_book_sources(
    state: tauri::State<'_, AppState>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let user_ns = "default";
    // 清空全部时书架里可能仍留着已不在书源表里的历史 origin。
    // 从书架一并收集, 否则这些源的缓存会永远清不掉。
    let mut deleted_urls = state
        .book_source_service
        .list(&user_ns)
        .await?
        .into_iter()
        .map(|source| source.book_source_url)
        .collect::<HashSet<_>>();
    if let Ok(books) = state.book_service.get_bookshelf(&user_ns).await {
        deleted_urls.extend(books.into_iter().map(|book| book.origin).filter(|origin| {
            let origin = origin.trim();
            !origin.is_empty()
                && !is_local_txt_origin(origin)
                && !is_local_epub_origin(origin)
                && !is_local_pdf_origin(origin)
        }));
    }
    state.book_source_service.delete_all(&user_ns).await?;
    if let Err(err) = state
        .book_service
        .remove_source_candidates(&user_ns, &deleted_urls)
        .await
    {
        tracing::warn!("清理书源候选失败(继续删除缓存): {err}");
    }
    // 清空书源时一并清空这些源留下的全部章节缓存。
    let cache_task_books = state
        .book_service
        .books_for_sources(&user_ns, &deleted_urls)
        .await
        .into_iter()
        .map(|book| book.book_url)
        .collect::<Vec<_>>();
    crate::api::commands::book::cancel_cache_tasks_for_books(&cache_task_books);
    state
        .book_service
        .delete_caches_for_sources(&user_ns, &deleted_urls)
        .await;
    // 清空书源时一并清空全部登录 Cookie(批量, 避免 N 次写锁竞争)。
    let deleted_list = deleted_urls.iter().cloned().collect::<Vec<_>>();
    state
        .book_service
        .clear_source_cookies(&user_ns, &deleted_list)
        .await;
    state
        .book_service
        .remove_source_states(&user_ns, &deleted_list)
        .await;
    Ok(ApiResponse::ok(serde_json::json!({"deleted": true})))
}

fn extract_sources(payload: serde_json::Value) -> Result<Vec<BookSource>, AppError> {
    if let Some(items) = payload.as_array() {
        return items
            .iter()
            .cloned()
            .map(|value| {
                book_source_from_value(value).map_err(|e| AppError::BadRequest(e.to_string()))
            })
            .collect();
    }
    if let Some(obj) = payload.as_object() {
        for key in ["bookSourceList", "bookSources", "data", "sources"] {
            if let Some(v) = obj.get(key) {
                if let Some(items) = v.as_array() {
                    return items
                        .iter()
                        .cloned()
                        .map(|value| {
                            book_source_from_value(value)
                                .map_err(|e| AppError::BadRequest(e.to_string()))
                        })
                        .collect();
                }
            }
        }
        // 单个书源对象直接导入(与复制粘贴保存的惯用格式一致)
        return Ok(vec![book_source_from_value(payload)
            .map_err(|e| AppError::BadRequest(e.to_string()))?]);
    }
    Err(AppError::BadRequest(
        "invalid book sources payload".to_string(),
    ))
}

async fn invalidate_shelf_book_source_caches(
    state: &AppState,
    user_ns: &str,
) -> Result<(), AppError> {
    let books = state.book_service.get_bookshelf(user_ns).await?;
    for book in books {
        state
            .book_service
            .delete_book_sources_cache(user_ns, &book.book_url)
            .await?;
    }
    Ok(())
}

fn source_became_available(existing: Option<&BookSource>, incoming: &BookSource) -> bool {
    incoming.is_enabled() && match existing {
        Some(source) => !source.is_enabled(),
        None => true,
    }
}

#[derive(Debug, Deserialize)]
pub struct RemoteSourceParam {
    url: String,
}

/// 从 `legado://` / `yuedu://` 一键导入链接里取出真正的 http(s) 地址。
///
/// 手机端这些是系统协议, PC 端没有注册, 用户在书源管理里直接粘贴整条链接
/// 是自然用法 —— 直接把它交给 reqwest 会得到 `BadScheme`。这里按
/// `?src=` / `?url=` 取值, 并只接受 http(s)(导入地址来自第三方网页,
/// 不能让 `file:` 之类借道读取本地文件)。
fn resolve_remote_source_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("legado://") || lower.starts_with("yuedu://")) {
        // 普通 http(s) 地址: 原样使用, 保持既有行为。
        if lower.starts_with("http://") || lower.starts_with("https://") {
            return Ok(trimmed.to_string());
        }
        return Err("请输入 http(s) 或 legado:// / yuedu:// 开头的一键导入链接".to_string());
    }

    let query = trimmed.split_once('?').map(|(_, q)| q).unwrap_or("");
    let mut candidate: Option<String> = None;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else { continue };
        if key == "src" || key == "url" {
            let decoded = urlencoding::decode(value).map(|v| v.into_owned()).unwrap_or_else(|_| value.to_string());
            candidate = Some(decoded);
            break;
        }
    }

    let Some(candidate) = candidate else {
        return Err("这个导入链接里没有 src 参数".to_string());
    };
    let candidate = candidate.trim();
    let candidate_lower = candidate.to_ascii_lowercase();
    if !(candidate_lower.starts_with("http://") || candidate_lower.starts_with("https://")) {
        return Err("导入链接里的地址必须是 http(s)".to_string());
    }
    Ok(candidate.to_string())
}

#[tauri::command]
pub async fn read_remote_source_file(
    state: tauri::State<'_, AppState>,
    req: RemoteSourceParam,
) -> Result<ApiResponse<Vec<String>>, AppError> {
    let client = state.book_service.http_client();
    let target = resolve_remote_source_url(&req.url).map_err(AppError::BadRequest)?;

    let text = client
        .get(&target)
        .send()
        .await
        .map_err(|e| {
            tracing::error!("Failed to fetch remote source from {}: {:?}", target, e);
            AppError::BadRequest(format!("网络请求失败: {}", e))
        })?
        .text()
        .await
        .map_err(|e| AppError::BadRequest(format!("读取响应失败: {}", e)))?;

    let sources: Vec<BookSource> = serde_json::from_str::<serde_json::Value>(&text)
        .map_err(|_| AppError::BadRequest("invalid book sources json format".to_string()))
        .and_then(extract_sources)?;

    // Return as array of JSON strings (frontend expects each item to be a JSON string)
    let json_str = serde_json::to_string(&sources)
        .map_err(|e| AppError::BadRequest(format!("序列化书源失败: {}", e)))?;

    Ok(ApiResponse::ok(vec![json_str]))
}

#[tauri::command]
pub async fn read_source_file(
    request: tauri::ipc::Request<'_>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    // 扩展名判断先于 body 解码：与原实现一致，非法扩展名一律返回
    // "No json file uploaded"，而不是先报 body 形式的错。
    let file_name = decode_header_file_name(&request)?;
    if file_name.ends_with(".json") || file_name.ends_with(".txt") {
        let file = decode_upload_body(request.body())?;
        let text = String::from_utf8_lossy(&file);
        let sources: Vec<BookSource> = serde_json::from_str::<serde_json::Value>(&text)
            .map_err(|_| {
                AppError::BadRequest("invalid book sources json format".to_string())
            })
            .and_then(extract_sources)?;
        return Ok(ApiResponse::ok(serde_json::to_value(sources).unwrap_or_default()));
    }
    Err(AppError::BadRequest("No json file uploaded".to_string()))
}

/// Opens the native save dialog on desktop and writes a formatted book-source
/// export. Browser callers should keep using the frontend download fallback.
#[tauri::command]
pub async fn export_book_sources_to_file(
    app: tauri::AppHandle,
    sources: Vec<BookSource>,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    let Some(file) = app
        .dialog()
        .file()
        .set_title("导出书源")
        .set_file_name(format!("reader-book-sources-{}.json", export_timestamp()))
        .add_filter("JSON 文件", &["json"])
        .blocking_save_file()
    else {
        return Ok(ApiResponse::ok(serde_json::json!({"saved": false, "cancelled": true})));
    };
    let path = file
        .into_path()
        .map_err(|error| AppError::BadRequest(format!("无法访问导出路径：{error}")))?;
    let json = serde_json::to_vec_pretty(&sources)
        .map_err(|error| AppError::Internal(error.into()))?;
    tokio::fs::write(&path, json)
        .await
        .map_err(|error| AppError::Internal(error.into()))?;
    Ok(ApiResponse::ok(serde_json::json!({
        "saved": true,
        "path": path.to_string_lossy(),
    })))
}

fn export_timestamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

#[tauri::command]
pub async fn set_as_default_book_sources(
    _state: tauri::State<'_, AppState>,
    _req: UsernameParam,
) -> Result<ApiResponse<serde_json::Value>, AppError> {
    // Single-user desktop: no default-source ownership model.
    Ok(ApiResponse::ok(
        serde_json::json!({"success": true, "count": 0}),
    ))
}

#[tauri::command]
pub async fn get_auto_source_verification(
    state: tauri::State<'_, AppState>,
) -> Result<bool, AppError> {
    Ok(state.book_service.auto_source_verification_enabled())
}

#[tauri::command]
pub async fn set_auto_source_verification(
    state: tauri::State<'_, AppState>,
    enabled: bool,
) -> Result<bool, AppError> {
    state
        .book_service
        .set_auto_source_verification(enabled)
        .map_err(|error| AppError::Internal(error))?;
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn browser_request(await_result: bool, panel_id: Option<&str>) -> crate::service::book_service::ShowBrowserRequest {
        crate::service::book_service::ShowBrowserRequest {
            url: "https://example.test/challenge".to_string(),
            html: None,
            preload_js: None,
            options: None,
            title: Some("验证".to_string()),
            await_result,
            panel_id: panel_id.map(str::to_string),
            external_window: false,
            book_source_url: Some("https://example.test".to_string()),
            await_panel_id: None,
            headless: false,
            delay_ms: 0,
            headers: Vec::new(),
        }
    }

    #[test]
    fn awaited_panel_request_is_converted_to_a_waitable_external_window() {
        let request = normalize_awaited_browser_request(
            browser_request(true, Some("panel-1")),
        )
        .unwrap();

        assert!(request.external_window);
        assert_eq!(request.await_panel_id.as_deref(), Some("panel-1"));

        let plain = normalize_awaited_browser_request(
            browser_request(false, Some("panel-2")),
        )
        .unwrap();
        assert!(!plain.external_window);
        assert!(plain.await_panel_id.is_none());
    }

    #[test]
    fn awaited_panel_request_without_an_id_fails_instead_of_waiting_forever() {
        let error = normalize_awaited_browser_request(browser_request(true, None))
            .unwrap_err();
        assert!(error.contains("面板标识"));
    }

    #[test]
    fn requested_source_urls_rejects_batches_above_limit() {
        let urls = (0..101)
            .map(|index| format!("https://source-{index}.example"))
            .collect::<Vec<_>>();

        let err = normalize_requested_source_urls(Some(&urls)).unwrap_err();

        assert!(matches!(err, AppError::BadRequest(message) if message.contains("100")));
    }

    /// 书源管理里的「网络导入」: 用户直接粘贴源仓库的一键导入链接是自然用法,
    /// 直接交给 reqwest 会得到 `BadScheme`。这里必须把 src 取出来。
    #[test]
    fn resolve_remote_source_url_unwraps_import_links() {
        assert_eq!(
            resolve_remote_source_url(
                "yuedu://booksource/importonline?src=https://repo.example.com/yuedu/shuyuan/json/id/1.json"
            )
            .unwrap(),
            "https://repo.example.com/yuedu/shuyuan/json/id/1.json"
        );
        assert_eq!(
            resolve_remote_source_url(
                "legado://import/booksource?src=https%3A%2F%2Fexample.com%2Fs.json"
            )
            .unwrap(),
            "https://example.com/s.json"
        );
        // 普通地址与前后空白照常处理。
        assert_eq!(
            resolve_remote_source_url("  https://example.com/a.json ").unwrap(),
            "https://example.com/a.json"
        );
    }

    #[test]
    fn resolve_remote_source_url_rejects_unsafe_input() {
        // 非 http(s) 目标不能被导入链接借道(避免读取本地文件)。
        assert!(resolve_remote_source_url("legado://import/x?src=file:///C:/a.json").is_err());
        assert!(resolve_remote_source_url("legado://import/x").is_err());
        assert!(resolve_remote_source_url("mailto:a@b.c").is_err());
    }

    #[test]
    fn extract_sources_accepts_single_source_object() {
        let payload = json!({
            "bookSourceName": "single",
            "bookSourceUrl": "https://single.example",
            "ruleSearch": {"bookList": ".item"}
        });
        let sources = extract_sources(payload).expect("single object should import");
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].book_source_name, "single");
    }

    #[test]
    fn extract_sources_accepts_array() {
        let payload = json!([
            {"bookSourceName": "a", "bookSourceUrl": "https://a.example"},
            {"bookSourceName": "b", "bookSourceUrl": "https://b.example"}
        ]);
        let sources = extract_sources(payload).expect("array should import");
        assert_eq!(sources.len(), 2);
    }

    #[test]
    fn extract_sources_accepts_wrapper_key() {
        let payload = json!({
            "bookSourceList": [
                {"bookSourceName": "wrapped", "bookSourceUrl": "https://wrapped.example"}
            ]
        });
        let sources = extract_sources(payload).expect("wrapped list should import");
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].book_source_name, "wrapped");
    }

    #[test]
    fn extract_sources_rejects_invalid_payload() {
        // 非对象/数组(字符串、数字等)不是合法书源载荷
        let err = extract_sources(json!("just a string")).unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)));
        let err = extract_sources(json!(42)).unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)));
    }

    #[test]
    fn source_became_available_only_for_new_or_reenabled_sources() {
        let enabled = BookSource {
            book_source_url: "https://source.example".to_string(),
            enabled: Some(true),
            ..BookSource::default()
        };
        let disabled = BookSource {
            enabled: Some(false),
            ..enabled.clone()
        };

        assert!(source_became_available(None, &enabled));
        assert!(!source_became_available(None, &disabled));
        assert!(source_became_available(Some(&disabled), &enabled));
        assert!(!source_became_available(Some(&enabled), &enabled));
    }

    /// 移动 UA 应被识别，用于按手机尺寸渲染独立窗口。
    #[test]
    fn detects_mobile_user_agents() {
        for ua in [
            "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
            "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
            // 不写 Mobile 的安卓浏览器
            "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36",
            // 大小写不应影响判定
            "mozilla/5.0 (linux; android 12) mobile safari",
        ] {
            assert!(is_mobile_user_agent(ua), "应判为移动端: {ua}");
        }
    }

    /// 桌面 UA 不能被误判 —— 否则正常网页会被塞进 420px 窄窗口。
    #[test]
    fn does_not_treat_desktop_user_agents_as_mobile() {
        for ua in [
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "",
        ] {
            assert!(!is_mobile_user_agent(ua), "不应判为移动端: {ua}");
        }
    }

    /// 视口脚本必须同时处理「固定宽度 viewport」与「滚动被锁」两件事。
    #[test]
    fn mobile_viewport_script_covers_both_failure_modes() {
        let script = mobile_viewport_script();
        // 1) 把 width=<数字> 改成 device-width
        assert!(script.contains("device-width"), "应改写 viewport 为 device-width");
        // 2) 放开被锁死的纵向滚动
        assert!(script.contains("overflowY"), "应处理 overflow 锁死");
        assert!(script.contains("scrollHeight"), "应检测文档是否比视口高");
        // 幂等：重复注入不应叠加
        assert!(script.contains("__readerMobileViewport"));
    }

    #[test]
    fn window_profile_evaluates_script_headers_for_user_agent_and_referer() {
        let source = crate::model::book_source::book_source_from_value(json!({
            "bookSourceName": "脚本头",
            "bookSourceUrl": "https://www.example.test",
            "header": "@js: JSON.stringify({\"User-Agent\": \"Mozilla/5.0 (Linux; Android 13; Pixel 7) Mobile Safari/537.36\", \"Referer\": baseUrl})"
        }))
        .unwrap();

        let profile = source_window_profile_from_source(&source);
        assert_eq!(
            profile.user_agent.as_deref(),
            Some("Mozilla/5.0 (Linux; Android 13; Pixel 7) Mobile Safari/537.36")
        );
        assert!(profile
            .headers
            .iter()
            .any(|(name, value)| name.eq_ignore_ascii_case("referer") && value == "https://www.example.test"));
        assert!(!profile
            .headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case("user-agent")));
    }

    }
