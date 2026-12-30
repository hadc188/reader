use crate::{
    crawler::{fetcher::{data_uri_response, RequestSpec}, source_session::SourceHttpContext},
    model::book_source::BookSource,
    parser::js::source_http_context,
    service::book_service::{register_source_panel, ShowBrowserRequest, SourcePanelEntry},
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{mpsc, Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

/// 书源脚本与宿主之间的浏览器桥。
/// `allow_visible_verification` 控制是否允许弹出可见验证窗口。
#[derive(Clone)]
pub struct BrowserHandler {
    invoke: Arc<dyn Fn(ShowBrowserRequest) -> Result<(), String> + Send + Sync>,
    allow_visible_verification: bool,
}

impl BrowserHandler {
    pub fn interactive(
        invoke: impl Fn(ShowBrowserRequest) -> Result<(), String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            invoke: Arc::new(invoke),
            allow_visible_verification: true,
        }
    }

    pub fn background_only(&self) -> Self {
        Self {
            invoke: Arc::clone(&self.invoke),
            allow_visible_verification: false,
        }
    }

    pub fn allows_visible_verification(&self) -> bool {
        self.allow_visible_verification
    }

    pub fn call(&self, request: ShowBrowserRequest) -> Result<(), String> {
        if !self.allow_visible_verification && !request.headless {
            return Err(
                "当前操作不弹出网页验证窗口，可在设置中开启“主动弹出站点验证”，或在书源登录中手动完成验证".to_string(),
            );
        }
        (self.invoke)(request)
    }
}

#[derive(Clone)]
struct BrowserContext {
    source_url: String,
    http: SourceHttpContext,
    handler: BrowserHandler,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct BrowserPage {
    pub url: String,
    pub body: String,
}

thread_local! {
    static BROWSER_CONTEXT: RefCell<Option<BrowserContext>> = const { RefCell::new(None) };
    static BROWSER_CANCELLED: RefCell<bool> = const { RefCell::new(false) };
    static BROWSER_CANCEL_REASON: RefCell<Option<String>> = const { RefCell::new(None) };
    static BROWSER_USED: RefCell<bool> = const { RefCell::new(false) };
    static BROWSER_PAGE: RefCell<Option<BrowserPage>> = const { RefCell::new(None) };
}

fn mark_browser_cancelled(reason: impl Into<String>) {
    BROWSER_CANCELLED.with(|cell| cell.replace(true));
    let reason = reason.into();
    BROWSER_CANCEL_REASON.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = Some(reason);
        }
    });
}

type BrowserReply = Result<BrowserPage, String>;
static PENDING: LazyLock<Mutex<HashMap<String, mpsc::SyncSender<BrowserReply>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone)]
pub struct VerificationFlight {
    state: Arc<Mutex<VerificationFlightState>>,
}

enum VerificationFlightState {
    Active {
        waiters: Vec<(String, String)>,
    },
    Complete {
        outcome: Result<(), String>,
        completed_at: Instant,
    },
}

pub enum VerificationFlightJoin {
    Wait,
    Start(VerificationFlight),
    Ready,
    Failed(String),
}

/// 短暂复用已完成的验证结果，避免同一站点的并发请求重复弹窗。
const VERIFICATION_REUSE_WINDOW: Duration = Duration::from_secs(10);
static VERIFICATION_FLIGHTS: LazyLock<Mutex<HashMap<String, VerificationFlight>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn with_browser_handler<T>(
    source: &BookSource,
    handler: Option<BrowserHandler>,
    run: impl FnOnce() -> T,
) -> anyhow::Result<T> {
    let context = match handler {
        Some(handler) => Some(BrowserContext {
            source_url: source.book_source_url.clone(),
            http: source_http_context(&source.book_source_url)?,
            handler,
        }),
        None => None,
    };
    struct Restore(Option<BrowserContext>);
    impl Drop for Restore {
        fn drop(&mut self) {
            reset_browser_state();
            BROWSER_CONTEXT.with(|cell| cell.replace(self.0.take()));
        }
    }
    reset_browser_state();
    let _restore = Restore(BROWSER_CONTEXT.with(|cell| cell.replace(context)));
    Ok(run())
}

pub fn reset_browser_state() {
    BROWSER_CANCELLED.with(|cell| cell.replace(false));
    BROWSER_CANCEL_REASON.with(|cell| {
        cell.borrow_mut().take();
    });
    BROWSER_USED.with(|cell| cell.replace(false));
    BROWSER_PAGE.with(|cell| {
        cell.borrow_mut().take();
    });
}

pub fn browser_was_cancelled() -> bool {
    BROWSER_CANCELLED.with(|cell| *cell.borrow())
}

pub fn browser_handler_available() -> bool {
    BROWSER_CONTEXT.with(|cell| cell.borrow().is_some())
}

pub fn take_browser_cancelled() -> bool {
    BROWSER_CANCELLED.with(|cell| cell.replace(false))
}

pub fn take_browser_cancel_reason() -> Option<String> {
    BROWSER_CANCEL_REASON.with(|cell| cell.borrow_mut().take())
}

pub fn take_browser_used() -> bool {
    BROWSER_USED.with(|cell| cell.replace(false))
}

pub fn take_browser_page() -> Option<BrowserPage> {
    BROWSER_PAGE.with(|cell| cell.borrow_mut().take())
}

/// Host data: pages on the reader origin so they can use the source bridge.
/// Keep the source's HTTP context even when its identifier is not a URL.
pub fn register_browser_request(
    mut request: ShowBrowserRequest,
    mut entry: SourcePanelEntry,
) -> anyhow::Result<ShowBrowserRequest> {
    entry.url = request.url.clone();
    entry.html = match request.html.as_ref() {
        Some(html) => html.clone(),
        None => data_uri_response(&RequestSpec { url: request.url.clone(), ..Default::default() })?
            .map(|response| response.body).unwrap_or_default(),
    };
    entry.preload_js = request.preload_js.clone();
    request.panel_id = Some(register_source_panel(entry));
    // HTML and preload code are served through /sourcePanel, not duplicated in IPC.
    request.html = None;
    request.preload_js = None;
    if request.url.starts_with("data:") { request.url.clear(); }
    Ok(request)
}

pub fn source_panel_entry(source_url: &str) -> anyhow::Result<SourcePanelEntry> {
    Ok(SourcePanelEntry {
        book_source_url: source_url.to_string(),
        http: Some(source_http_context(source_url)?),
        ..Default::default()
    })
}

/// Suspend only the blocking JS worker. The desktop receives the panel over an
/// IPC channel and confirms/cancels it through a separate request; the original
/// QuickJS stack then continues once, with the user's actual document.
pub fn await_browser(mut request: ShowBrowserRequest) -> BrowserReply {
    let context = BROWSER_CONTEXT.with(|cell| cell.borrow().clone())
        .ok_or_else(|| "此操作需要打开书源登录窗口后确认网页结果".to_string())?;
    request.await_result = true;
    let request = register_browser_request(request, SourcePanelEntry {
        book_source_url: context.source_url,
        http: Some(context.http),
        ..Default::default()
    }).map_err(|err| err.to_string())?;
    let panel_id = request.panel_id.clone().expect("registered panel");
    let (sender, receiver) = mpsc::sync_channel(1);
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).insert(panel_id.clone(), sender);
    struct PendingPanel(String);
    impl Drop for PendingPanel {
        fn drop(&mut self) {
            PENDING.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
            crate::service::book_service::remove_source_panel(&self.0);
        }
    }
    let _pending = PendingPanel(panel_id);
    let outcome = context.handler.call(request).and_then(|_| {
        receiver.recv_timeout(Duration::from_secs(30 * 60))
            .map_err(|_| "网页操作已结束或等待超时".to_string())?
    });
    if let Err(error) = &outcome {
        mark_browser_cancelled(error.clone());
    }
    outcome
}

/// 把「看一眼就走」的链接交给独立窗口：**只投递请求，不等待**。
///
/// 与 `await_browser` 的区别是不同步等用户操作 —— 注册页/用户后台这类页面
/// 打开即可，脚本不需要从里面回读数据，所以直接返回让 JS 继续跑，避免把
/// 整个解析线程挂在一个可能永远关不掉的窗口上。
pub fn request_external_window(request: ShowBrowserRequest) -> Result<(), String> {
    let context = BROWSER_CONTEXT
        .with(|cell| cell.borrow().clone())
        .ok_or_else(|| "此操作需要先打开书源登录窗口".to_string())?;
    context.handler.call(request)
}

/// 打开独立窗口并等待关闭，对应 `java.startBrowserAwait` 的阻塞语义。
pub fn await_external_window(request: ShowBrowserRequest) -> BrowserReply {
    let context = BROWSER_CONTEXT.with(|cell| cell.borrow().clone())
        .ok_or_else(|| "此操作需要打开书源登录窗口后确认网页结果".to_string())?;
    let await_panel_id = format!("external-{}", uuid::Uuid::new_v4());
    let mut request = request;
    request.external_window = true;
    request.await_result = true;
    // 前端读这个字段：非空表示脚本正等这个窗口关闭，关窗要唤醒。
    request.await_panel_id = Some(await_panel_id.clone());
    let (sender, receiver) = mpsc::sync_channel(1);
    PENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(await_panel_id.clone(), sender);
    struct PendingPanel(String);
    impl Drop for PendingPanel {
        fn drop(&mut self) {
            PENDING
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&self.0);
        }
    }
    let _pending = PendingPanel(await_panel_id.clone());
    // 投递给前端（前端收到后开窗口）。失败说明没有前端在听 —— 直接返回，
    // 别让脚本空等 30 分钟。
    BROWSER_USED.with(|cell| cell.replace(true));
    if let Err(error) = context.handler.call(request) {
        mark_browser_cancelled(error.clone());
        return Err(error);
    }
    // 与 `await_browser` 同一量级的超时：用户可能把窗口晾很久。
    match receiver.recv_timeout(Duration::from_secs(30 * 60)) {
        Ok(outcome) => match outcome {
            Ok(page) => {
                BROWSER_PAGE.with(|cell| cell.borrow_mut().replace(page.clone()));
                Ok(page)
            }
            Err(error) => {
                let reason = if error == "已取消网页操作" {
                    "网页验证尚未完成，请等待站点正文加载后再关闭验证窗口".to_string()
                } else {
                    error.clone()
                };
                mark_browser_cancelled(reason);
                Err(error)
            }
        },
        Err(_) => {
            let error = "网页操作已结束或等待超时".to_string();
            mark_browser_cancelled(error.clone());
            Err(error)
        }
    }
}

/// 在隐藏窗口中加载 `webView:true` 请求，返回最终文档。
pub fn await_background_webview(mut request: ShowBrowserRequest) -> BrowserReply {
    let context = BROWSER_CONTEXT
        .with(|cell| cell.borrow().clone())
        .ok_or_else(|| "此操作缺少书源网页执行上下文".to_string())?;
    let await_panel_id = format!("background-{}", uuid::Uuid::new_v4());
    request.headless = true;
    request.external_window = false;
    request.await_result = true;
    request.await_panel_id = Some(await_panel_id.clone());
    let (sender, receiver) = mpsc::sync_channel(1);
    PENDING
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(await_panel_id.clone(), sender);
    struct PendingBackground(String);
    impl Drop for PendingBackground {
        fn drop(&mut self) {
            PENDING
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&self.0);
        }
    }
    let _pending = PendingBackground(await_panel_id);
    context.handler.call(request).map_err(|error| error.to_string())?;
    receiver
        .recv_timeout(Duration::from_secs(65))
        .map_err(|_| "后台网页加载超时".to_string())?
}

/// 加入进行中的站点验证，共享同一个可见窗口。
pub fn join_verification_flight(
    key: &str,
    await_panel_id: &str,
    requested_url: &str,
) -> VerificationFlightJoin {
    let mut flights = VERIFICATION_FLIGHTS
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    // 清理过期的完成记录，避免验证过的站点在全局表里永久驻留。
    let now = Instant::now();
    flights.retain(|_, flight| {
        let state = flight
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        match &*state {
            VerificationFlightState::Active { .. } => true,
            VerificationFlightState::Complete { completed_at, .. } => {
                now.saturating_duration_since(*completed_at) <= VERIFICATION_REUSE_WINDOW
            }
        }
    });
    if let Some(existing) = flights.get(key).cloned() {
        let mut state = existing
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        match &mut *state {
            VerificationFlightState::Active { waiters } => {
                waiters.push((await_panel_id.to_string(), requested_url.to_string()));
                return VerificationFlightJoin::Wait;
            }
            VerificationFlightState::Complete { outcome, .. } => {
                return match outcome {
                    Ok(()) => VerificationFlightJoin::Ready,
                    Err(error) => VerificationFlightJoin::Failed(error.clone()),
                };
            }
        }
    }

    let flight = VerificationFlight {
        state: Arc::new(Mutex::new(VerificationFlightState::Active {
            waiters: vec![(await_panel_id.to_string(), requested_url.to_string())],
        })),
    };
    flights.insert(key.to_string(), flight.clone());
    VerificationFlightJoin::Start(flight)
}

/// 完成站点验证并唤醒所有等待方。
pub fn finish_verification_flight(flight: VerificationFlight, outcome: BrowserReply) {
    let lightweight = outcome
        .as_ref()
        .map(|_| ())
        .map_err(|error| error.clone());
    let (waiters, outcome) = {
        let mut state = flight
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let waiters = match std::mem::replace(
            &mut *state,
            VerificationFlightState::Complete {
                outcome: lightweight,
                completed_at: Instant::now(),
            },
        ) {
            VerificationFlightState::Active { waiters } => waiters,
            VerificationFlightState::Complete { .. } => Vec::new(),
        };
        (waiters, outcome)
    };

    if outcome.is_err() {
        // 验证失败时移除记录，下次重新开始。
        let mut flights = VERIFICATION_FLIGHTS
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        flights.retain(|_, current| !Arc::ptr_eq(&current.state, &flight.state));
    }

    for (index, (panel_id, requested_url)) in waiters.into_iter().enumerate() {
        match &outcome {
            Ok(page) => complete_external_window_page(
                &panel_id,
                &requested_url,
                if index == 0 { &page.body } else { "" },
            ),
            Err(error) => fail_browser(&panel_id, error.clone()),
        }
    }
}

/// 独立窗口关闭时调用，唤醒 `await_external_window` 的等待方（空 body 表示仅确认操作完成）。
pub fn complete_external_window(panel_id: &str, url: &str) {
    complete_external_window_page(panel_id, url, "");
}

/// 用最终 URL 和页面文档结束等待中的窗口请求。
pub fn complete_external_window_page(panel_id: &str, url: &str, body: &str) {
    let sender = PENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(panel_id);
    if let Some(sender) = sender {
        let _ = sender.send(Ok(BrowserPage {
            url: url.to_string(),
            body: body.to_string(),
        }));
    }
}
pub fn complete_browser(panel_id: &str, page: BrowserPage) -> Result<(), String> {
    if page.body.trim().is_empty() {
        return Err("网页尚未加载完成，请稍后确认".to_string());
    }
    let sender = PENDING.lock().unwrap_or_else(|e| e.into_inner()).remove(panel_id)
        .ok_or_else(|| "网页操作已结束，请重新打开".to_string())?;
    sender.send(Ok(page)).map_err(|_| "网页操作已结束".to_string())
}

pub fn cancel_browser(panel_id: &str) {
    fail_browser(panel_id, "已取消网页操作");
}

pub fn fail_browser(panel_id: &str, error: impl Into<String>) {
    if let Some(sender) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).remove(panel_id) {
        let _ = sender.send(Err(error.into()));
    }
}
