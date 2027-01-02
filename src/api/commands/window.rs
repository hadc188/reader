use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::app::window_state::{
    capture, monitor_rects, sanitize, sanitize_geometry, InitialGeometry, WindowState,
    WindowStateStore,
};

/// 窗口整体不透明度的下限。低于该值时文字与控件会淡到几乎不可读，
/// 且 Windows 分层窗口在极低 alpha 下更容易出现整窗“消失”的观感。
pub const WINDOW_OPACITY_MIN: f64 = 0.1;

/// 主窗口当前生效的整窗不透明度。
///
/// 必须由 Rust 侧记住：tao 的 `set_always_on_top`（迷你模式切换）会通过
/// `WindowState::set_window_flags` 整体重算 `GWL_EXSTYLE`，把手工加的
/// `WS_EX_LAYERED` 冲掉。切换迷你模式后必须按这个值重放一次透明度。
static WINDOW_OPACITY: Mutex<f64> = Mutex::new(1.0);

/// 把任意输入钳制到可用的窗口不透明度区间。
///
/// 非有限值（NaN/Infinity）一律回落到 1.0：这类值通常来自前端脏存档，
/// 直接交给 Win32 会得到未定义行为。
pub fn normalize_window_opacity(value: f64) -> f64 {
    if !value.is_finite() {
        return 1.0;
    }
    value.clamp(WINDOW_OPACITY_MIN, 1.0)
}

/// 当前窗口上是否留着本进程写入的非 255 alpha。
/// 100% 且未改过 alpha 时跳过分层窗口 API，避免透明 WebView2 窗口合成丢首帧。
static LAYERED_ALPHA_DIRTY: AtomicBool = AtomicBool::new(false);

/// 是否仍有后台音频在运行（有则不挂起脚本）。
static WEBVIEW_AUDIO_ACTIVE: AtomicBool = AtomicBool::new(false);
/// 是否希望保持后台低内存状态，恢复前台时立即清掉以作废延迟任务和挂起回调。
static WEBVIEW_LOW_MEMORY_DESIRED: AtomicBool = AtomicBool::new(false);
/// 低内存调度代次，作废过期的延迟任务。
static LOW_MEMORY_GENERATION: AtomicU64 = AtomicU64::new(0);
/// 当前是否已应用低内存配置，避免重复焦点事件反复下发 COM 调用。
static WEBVIEW_LOW_MEMORY_APPLIED: AtomicBool = AtomicBool::new(false);

/// 把不透明度写到窗口上（不记录状态）。
///
/// 采用 `WS_EX_LAYERED` + `SetLayeredWindowAttributes(LWA_ALPHA)`。
/// 100% 且此前没改过 alpha 时直接返回；从低不透明度恢复时把 alpha 写回 255，
/// 不要移除 `WS_EX_LAYERED`（tao/WebView2 可能依赖它）。
#[cfg(target_os = "windows")]
fn apply_window_opacity(window: &tauri::WebviewWindow, opacity: f64) -> Result<(), String> {
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetLayeredWindowAttributes, SetWindowLongW, GWL_EXSTYLE, LWA_ALPHA,
        WS_EX_LAYERED,
    };

    let alpha = (opacity * 255.0).round() as u8;
    if alpha == 255 && !LAYERED_ALPHA_DIRTY.load(Ordering::SeqCst) {
        return Ok(());
    }

    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    // SAFETY: hwnd 来自 Tauri 的存活窗口；GetWindowLongW/SetWindowLongW 只
    // 读写该窗口的扩展样式，SetLayeredWindowAttributes 的目标也是同一个
    // 窗口。三者都是 Win32 文档允许的调用方式。
    unsafe {
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        if ex_style & (WS_EX_LAYERED.0 as i32) == 0 {
            SetWindowLongW(hwnd, GWL_EXSTYLE, ex_style | (WS_EX_LAYERED.0 as i32));
        }
        if SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA).is_err() {
            return Err("设置窗口透明度失败".to_string());
        }
    }
    LAYERED_ALPHA_DIRTY.store(alpha != 255, Ordering::SeqCst);
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn apply_window_opacity(_window: &tauri::WebviewWindow, _opacity: f64) -> Result<(), String> {
    Err("当前平台不支持窗口透明度".to_string())
}

/// 记录并应用整窗不透明度。
fn remember_and_apply(window: &tauri::WebviewWindow, opacity: f64) -> Result<(), String> {
    let opacity = normalize_window_opacity(opacity);
    apply_window_opacity(window, opacity)?;
    if let Ok(mut current) = WINDOW_OPACITY.lock() {
        *current = opacity;
    }
    Ok(())
}

/// 设置主窗口的整体不透明度（仅 Windows 生效）。
///
/// 非 Windows 平台返回错误而不是静默成功：前端据此隐藏入口，
/// 调用方也能区分“不支持”和“设置成功”。
#[tauri::command]
pub fn set_window_opacity(app: tauri::AppHandle, opacity: f64) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;
    remember_and_apply(&window, opacity)
}

/// 重新施加当前记录的透明度。
///
/// 供窗口扩展样式被第三方（tao 的置顶切换等）整体重算后调用。
pub fn reapply_window_opacity(window: &tauri::WebviewWindow) {
    let opacity = WINDOW_OPACITY
        .lock()
        .map(|value| *value)
        .unwrap_or(1.0);
    let _ = apply_window_opacity(window, opacity);
}

/// 强制整窗（含子窗口）同步重绘一次。
/// 兜底：透明窗口显示瞬间 WebView2 可能只提交局部脏区，未画区域会透出桌面。
#[cfg(target_os = "windows")]
pub fn force_full_redraw(window: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Gdi::{
        RedrawWindow, RDW_ALLCHILDREN, RDW_FRAME, RDW_INVALIDATE, RDW_UPDATENOW,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    // SAFETY: hwnd 来自 Tauri 的存活窗口；区域参数传 None 表示整窗失效。
    unsafe {
        let _ = RedrawWindow(
            Some(hwnd),
            None,
            None,
            RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME,
        );
    }
}

#[cfg(not(target_os = "windows"))]
pub fn force_full_redraw(_window: &tauri::WebviewWindow) {}

/// WebView2 内存级别（`Low` 回收缓存但不暂停脚本，回前台须恢复 `Normal`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WebviewMemoryLevel {
    Normal,
    Low,
}

/// 调整 WebView2 内存级别（非 Windows 为空操作）。
fn apply_webview_memory_level(window: &tauri::WebviewWindow, level: WebviewMemoryLevel) {
    #[cfg(target_os = "windows")]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows::core::Interface;

        let target = match level {
            WebviewMemoryLevel::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
            WebviewMemoryLevel::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        };
        let _ = window.with_webview(move |platform| {
            let Ok(controller) = platform.controller().cast::<ICoreWebView2_19>() else {
                return;
            };
            // SAFETY: controller 为当前主窗口活实例，且运行在主线程派发上下文中。
            let _ = unsafe { controller.SetMemoryUsageTargetLevel(target) };
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, level);
    }
}

/// 窗口是否处于隐藏到托盘或最小化状态（两者都不应继续占用前台渲染资源）。
pub fn is_window_in_background(window: &tauri::WebviewWindow) -> bool {
    !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false)
}

/// 显式设置 WebView2 `IsVisible`（仅 Win32 hide/最小化不会置 false，无法释放合成表面）。
#[cfg(target_os = "windows")]
fn set_webview_visibility(window: &tauri::WebviewWindow, visible: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
    use windows::core::Interface;

    let _ = window.with_webview(move |platform| {
        let Ok(controller) = platform.controller().cast::<ICoreWebView2Controller>() else {
            return;
        };
        // SAFETY: controller 为当前主窗口的活实例，with_webview 在所属线程执行。
        let _ = unsafe { controller.SetIsVisible(visible) };
    });
}

#[cfg(not(target_os = "windows"))]
fn set_webview_visibility(_window: &tauri::WebviewWindow, _visible: bool) {}

/// 挂起/恢复 WebView。`TrySuspend` 异步完成前若已恢复前台或播放音频，回调里补 `Resume`。
#[cfg(target_os = "windows")]
fn set_webview_suspended(window: &tauri::WebviewWindow, suspended: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2_3,
    };
    use webview2_com::TrySuspendCompletedHandler;
    use windows::core::Interface;

    let _ = window.with_webview(move |platform| {
        let Ok(controller) = platform.controller().cast::<ICoreWebView2Controller>() else {
            return;
        };
        let Ok(webview) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let Ok(webview) = webview.cast::<ICoreWebView2_3>() else {
            return;
        };
        if suspended {
            // 回调已在 WebView2 UI 线程，直接调句柄 Resume，不可再 with_webview 阻塞切线程（自死锁）。
            let resume_webview = webview.clone();
            let handler = TrySuspendCompletedHandler::create(Box::new(move |_result, suspended| {
                if suspended
                    && (!WEBVIEW_LOW_MEMORY_DESIRED.load(Ordering::SeqCst)
                        || WEBVIEW_AUDIO_ACTIVE.load(Ordering::SeqCst))
                {
                    // SAFETY: resume_webview 为该回调所属的同一个 ICoreWebView2_3 实例。
                    let _ = unsafe { resume_webview.Resume() };
                }
                Ok(())
            }));
            // SAFETY: webview 来自当前主窗口。
            if let Err(error) = unsafe { webview.TrySuspend(&handler) } {
                tracing::debug!("WebView2 TrySuspend 未受理: {error}");
            }
        } else {
            // SAFETY: Resume 对未挂起的 WebView 是幂等的（失败仅忽略返回结果）。
            let _ = unsafe { webview.Resume() };
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn set_webview_suspended(_window: &tauri::WebviewWindow, _suspended: bool) {}

/// 恢复前台正常内存状态：取消挂起、恢复控制器可见性并拉回 Normal。
pub fn restore_webview_foreground(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        WEBVIEW_LOW_MEMORY_DESIRED.store(false, Ordering::SeqCst);
        LOW_MEMORY_GENERATION.fetch_add(1, Ordering::SeqCst);
        if !WEBVIEW_LOW_MEMORY_APPLIED.swap(false, Ordering::SeqCst) {
            return;
        }
        // 先 Resume 再标可见，减少恢复首帧残影。
        set_webview_suspended(window, false);
        set_webview_visibility(window, true);
        apply_webview_memory_level(window, WebviewMemoryLevel::Normal);
        // 后台 Low 丢弃的瓦片可能未补齐，立即整窗重绘并在异步 Resume 后再补一次。
        force_full_redraw(window);
        let window_for_delayed_redraw = window.clone();
        let app_handle = window.app_handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            let _ = app_handle.run_on_main_thread(move || {
                force_full_redraw(&window_for_delayed_redraw);
            });
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

/// 后台音频播放时恢复脚本（保留 `IsVisible=false` 与 Low 内存级别，不占前台合成资源）。
fn resume_webview_for_background_audio(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        WEBVIEW_LOW_MEMORY_APPLIED.store(true, Ordering::SeqCst);
        set_webview_suspended(window, false);
        set_webview_visibility(window, false);
        apply_webview_memory_level(window, WebviewMemoryLevel::Low);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

/// 压缩 Rust 进程堆并归还非活跃物理工作集页（仅 Windows 生效）。
pub fn trim_process_heap() {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetProcessHeap() -> *mut core::ffi::c_void;
            fn HeapCompact(heap: *mut core::ffi::c_void, flags: u32) -> usize;
            fn GetCurrentProcess() -> *mut core::ffi::c_void;
            fn SetProcessWorkingSetSizeEx(
                process: *mut core::ffi::c_void,
                minimum_working_set_size: usize,
                maximum_working_set_size: usize,
                flags: u32,
            ) -> i32;
        }
        // SAFETY: 使用当前进程有效默认堆与伪句柄执行堆压缩与工作集整理。
        unsafe {
            let heap = GetProcessHeap();
            if !heap.is_null() {
                let _ = HeapCompact(heap, 0);
            }
            let _ = SetProcessWorkingSetSizeEx(GetCurrentProcess(), usize::MAX, usize::MAX, 0);
        }
    }
}

/// 隐藏/最小化后延迟 2s 切入后台低内存并回收缓存；代次令牌作废过期任务。
pub fn schedule_hidden_low_memory(window: tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        WEBVIEW_LOW_MEMORY_DESIRED.store(true, Ordering::SeqCst);
        let generation = LOW_MEMORY_GENERATION
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1);
        let app_handle = window.app_handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(2));
            if !WEBVIEW_LOW_MEMORY_DESIRED.load(Ordering::SeqCst)
                || LOW_MEMORY_GENERATION.load(Ordering::SeqCst) != generation
                || !is_window_in_background(&window)
            {
                return;
            }
            WEBVIEW_LOW_MEMORY_APPLIED.store(true, Ordering::SeqCst);
            apply_webview_memory_level(&window, WebviewMemoryLevel::Low);
            set_webview_visibility(&window, false);
            // 有后台朗读/音频时只隐藏合成输出并降内存级别，不冻结脚本。
            if !WEBVIEW_AUDIO_ACTIVE.load(Ordering::SeqCst) {
                set_webview_suspended(&window, true);
            }
            if let Some(state) = app_handle.try_state::<crate::api::AppState>() {
                let state = state.inner().clone();
                tauri::async_runtime::spawn(async move {
                    trim_backend_caches(&state).await;
                    trim_process_heap();
                });
            } else {
                trim_process_heap();
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

/// 裁剪全部后端内存缓存并收缩 SQLite 页缓存。
async fn trim_backend_caches(state: &crate::api::AppState) {
    state.book_service.trim_idle_caches().await;
    state.local_epub_book_service.trim_caches().await;
    state.local_txt_book_service.trim_caches().await;
    crate::api::protocol::trim_in_memory_caches();
    crate::api::commands::rss::trim_single_url_cache();
    state.book_source_service.shrink_db_memory().await;
}

/// 主动回收应用内空闲缓存与 WebView2 瞬态内存。
#[tauri::command]
pub async fn trim_app_memory(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::api::AppState>,
) -> Result<(), String> {
    trim_backend_caches(&state).await;
    trim_process_heap();

    #[cfg(target_os = "windows")]
    if let Some(window) = app.get_webview_window("main") {
        // 仅后台切 Low；前台 Low→Normal 脉冲会触发 V8 GC 导致弹窗收尾卡顿。
        if is_window_in_background(&window) {
            apply_webview_memory_level(&window, WebviewMemoryLevel::Low);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;

    Ok(())
}

/// 同步后台音频状态。
#[tauri::command]
pub fn set_webview_audio_active(app: tauri::AppHandle, active: bool) -> Result<(), String> {
    WEBVIEW_AUDIO_ACTIVE.store(active, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        if is_window_in_background(&window) {
            if active {
                // 若 WebView 正处于后台挂起态，必须立刻恢复脚本，否则音频流静默中断。
                resume_webview_for_background_audio(&window);
            } else {
                schedule_hidden_low_memory(window);
            }
        }
    }
    Ok(())
}

/// 统一显示主窗口的入口。
///
/// 老板键、托盘和单实例唤起都走这里，确保每次都重放整窗透明度并取消最小化；
/// 只调用 `show()` 会让部分显示路径看起来正常、老板键恢复时却丢失透明度。
pub fn show_main_window(window: &tauri::WebviewWindow) {
    // 托盘/老板键恢复无条件 Resume + 恢复可见（对未挂起实例幂等）。
    WEBVIEW_LOW_MEMORY_DESIRED.store(false, Ordering::SeqCst);
    LOW_MEMORY_GENERATION.fetch_add(1, Ordering::SeqCst);
    WEBVIEW_LOW_MEMORY_APPLIED.store(false, Ordering::SeqCst);
    set_webview_suspended(window, false);
    set_webview_visibility(window, true);
    apply_webview_memory_level(window, WebviewMemoryLevel::Normal);
    reapply_window_opacity(window);
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    force_full_redraw(window);
    // show 之后再重放一次：WebView/分层窗口在首次显示时会重建合成层，
    // 只在 show 前设置，隐藏后恢复仍有概率退回不透明。
    let window_after_show = window.clone();
    let app_handle = window.app_handle().clone();
    let _ = window.app_handle().run_on_main_thread(move || {
        reapply_window_opacity(&window_after_show);
        // 原生 alpha 已经重放后再通知前端，避免前端过早把它改回 100%。
        let _ = app_handle.emit("window-shown", ());
    });
}

/// 当前平台是否支持整窗不透明度。前端据此决定是否展示设置项，
/// 避免 macOS/Linux 上出现一个拖了没反应的滑块。
#[tauri::command]
pub fn is_window_opacity_supported() -> bool {
    cfg!(target_os = "windows")
}

/// 当前平台“无边框模式”的实现类型。
///
/// 目前只有 Windows 提供可切换的原生阴影；macOS/Linux 不提供无边框模式。
#[tauri::command]
pub fn window_borderless_kind() -> &'static str {
    if cfg!(target_os = "windows") {
        "shadow"
    } else {
        "none"
    }
}

/// Windows: 无边框模式开启 = 关闭阴影。
#[cfg(target_os = "windows")]
fn apply_borderless_mode(window: &tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    window
        .set_shadow(!enabled)
        .map_err(|error| format!("设置窗口阴影失败：{error}"))
}

#[cfg(not(target_os = "windows"))]
fn apply_borderless_mode(_window: &tauri::WebviewWindow, _enabled: bool) -> Result<(), String> {
    Ok(())
}

/// 切换无边框模式（仅 Windows 生效）。
#[tauri::command]
pub fn set_borderless_mode(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;
    apply_borderless_mode(&window, enabled)
}

/// 本轮关闭请求是否已被前端接管。
///
/// 外壳在拦截关闭请求后启动看门狗: 宽限期内前端若已 hide(关闭到托盘)或
/// destroy(退出), 就在这里置位, 看门狗据此退让; 否则替前端结束窗口, 避免
/// "窗口关不掉"。
///
/// 用显式回执而不是轮询窗口可见性: 隐藏到托盘后用户可能立刻从托盘重新打开
/// 窗口, 轮询会把那次重开误判成"前端没响应"并销毁窗口。
pub static CLOSE_REQUEST_HANDLED: AtomicBool = AtomicBool::new(false);

/// 前端回执: 这一轮关闭请求已经处理完(窗口已隐藏或已销毁)。
#[tauri::command]
pub fn acknowledge_close_request(app: tauri::AppHandle) {
    CLOSE_REQUEST_HANDLED.store(true, Ordering::SeqCst);
    // 关闭到托盘时前端会先 `hide()` 再回执；延迟检查若窗口仍隐藏，则切入低内存模式。
    if let Some(window) = app.get_webview_window("main") {
        schedule_hidden_low_memory(window);
    }
}

/// 窗口模式状态, 供前端决定是否使用紧凑布局。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowMode {
    pub mini_mode: bool,
    pub always_on_top: bool,
}

/// 读取当前状态(短暂持锁即释放)。
fn read_state(app: &tauri::AppHandle) -> Result<WindowState, String> {
    let store = app
        .try_state::<Mutex<WindowStateStore>>()
        .ok_or_else(|| "窗口状态未初始化".to_string())?;
    // `inner()` 返回与 AppHandle 同生命周期的引用, 避免把 MutexGuard 绑在
    // try_state 返回的临时 State 上(那样会借用局部变量)。
    let guard = store
        .inner()
        .lock()
        .map_err(|_| "窗口状态已损坏".to_string())?;
    Ok(guard.load().unwrap_or_default())
}

/// 写回状态(短暂持锁即释放)。
fn write_state(app: &tauri::AppHandle, state: WindowState) -> Result<(), String> {
    let store = app
        .try_state::<Mutex<WindowStateStore>>()
        .ok_or_else(|| "窗口状态未初始化".to_string())?;
    let mut guard = store
        .inner()
        .lock()
        .map_err(|_| "窗口状态已损坏".to_string())?;
    guard.save(state);
    Ok(())
}

/// 查询当前窗口模式(前端启动时同步紧凑布局)。
#[tauri::command]
pub fn get_window_mode(app: tauri::AppHandle) -> Result<WindowMode, String> {
    let mini_mode = read_state(&app)
        .map(|state| state.mini_mode)
        .unwrap_or(false);
    Ok(WindowMode {
        mini_mode,
        always_on_top: mini_mode,
    })
}

/// 切换迷你模式。
///
/// 进入时把当前常规几何先记下来(退出后能回到原位)并自动置顶; 退出时回到常规
/// 几何。两套几何分别保存, 因此来回切换不会丢失各自被调整过的尺寸。
///
/// 注意两点:
/// 1. 全程**不持锁**做窗口操作。`set_size`/`unmaximize` 会触发 `Resized`
///    事件, 其回调要拿同一把锁; 若在这里持锁调用它们就会自锁。
/// 2. 模式标志必须在窗口操作**之前**落盘。否则 `Resized` 回调读到的还是旧的
///    `mini_mode`, 会把新的迷你尺寸错记进常规几何, 退出迷你模式后就回不去了。
#[tauri::command]
pub fn toggle_mini_mode(app: tauri::AppHandle) -> Result<WindowMode, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;

    let mut state = read_state(&app)?;
    let monitors = monitor_rects(&window);
    let entering_mini = !state.mini_mode;
    let min_size = InitialGeometry::min_size_for(entering_mini);

    // 1) 先把当前几何固化到"切换前"的那一套, 并翻转模式标志落盘。
    if let Some(captured) = capture(&window, Some(state)) {
        state = captured;
    }
    state.mini_mode = entering_mini;
    write_state(&app, state)?;

    // 2) 再做窗口操作。此时事件回调看到的 mode 已经是新值, 会写入正确的那一套。
    //    窗口下限必须跟着切换: 迷你模式用更小的下限, 否则 320×240 会被常规
    //    下限(420×320)抬回去, 用户永远缩不到目标尺寸。
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_size.0, min_size.1)));
    if entering_mini {
        // 最大化与迷你模式互斥: 先还原, 否则在最大化状态下 set_size 不生效。
        let _ = window.unmaximize();
        let (width, height) = state.mini_size();
        let (x, y) = state.mini_position();
        let (size, position) = sanitize_geometry(width, height, x, y, &monitors, min_size);
        let _ = window.set_size(size);
        match position {
            Some(position) => {
                let _ = window.set_position(position);
            }
            None => {
                let _ = window.center();
            }
        }
        let _ = window.set_always_on_top(true);
    } else {
        let (size, position, maximized) = sanitize(state, &monitors, min_size);
        let _ = window.set_size(size);
        match position {
            Some(position) => {
                let _ = window.set_position(position);
            }
            None => {
                let _ = window.center();
            }
        }
        if maximized {
            let _ = window.maximize();
        }
        let _ = window.set_always_on_top(false);
    }

    // 3) 收尾: 把系统在 set_size 时做的尺寸修正(最小尺寸约束、显示器上限裁剪)
    //    记下来, 而不是残留我们请求的值。
    if let Some(final_state) = capture(&window, Some(state)) {
        state = final_state;
    }
    write_state(&app, state)?;

    // 4) 重新施加整窗透明度。
    //    上面的 set_always_on_top 会让 tao 通过 `WindowState::set_window_flags`
    //    整体重算 GWL_EXSTYLE，把手工加的 `WS_EX_LAYERED` 冲掉，
    //    表现就是"一切换迷你模式，窗口就不透明了"。这里按记住的值重放。
    reapply_window_opacity(&window);

    Ok(WindowMode {
        mini_mode: state.mini_mode,
        always_on_top: state.mini_mode,
    })
}

#[tauri::command]
pub fn configure_boss_key(
    app: tauri::AppHandle,
    shortcut: Option<String>,
) -> Result<(), String> {
    app.global_shortcut()
        .unregister_all()
        .map_err(|error| error.to_string())?;
    let Some(shortcut) = shortcut
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    else {
        return Ok(());
    };
    if shortcut.split('+').any(|part| {
        matches!(
            part.trim().to_ascii_lowercase().as_str(),
            "super" | "meta" | "win"
        )
    }) {
        return Err("老板键不能使用系统键".to_string());
    }
    let parsed = shortcut
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .map_err(|_| "快捷键格式无效".to_string())?;
    app.global_shortcut()
        .on_shortcut(parsed, |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                if window.is_visible().unwrap_or(false) {
                    let _ = window.hide();
                    schedule_hidden_low_memory(window);
                    return;
                }
                // 全局快捷键回调可能不在 Tauri 主线程上，Windows 的 show /
                // 分层窗口调用必须回到主线程，否则偶发显示但样式未恢复。
                let app_handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        show_main_window(&window);
                    }
                });
            }
        })
        .map_err(|error| format!("快捷键注册失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::{normalize_window_opacity, WINDOW_OPACITY_MIN};

    /// 默认必须是 1：老用户升级后窗口不能突然变半透明。
    #[test]
    fn window_opacity_defaults_to_opaque() {
        assert_eq!(normalize_window_opacity(1.0), 1.0);
        assert_eq!(normalize_window_opacity(0.72), 0.72);
    }

    /// 低于下限会淡到无法阅读，统一钳到下限。
    #[test]
    fn window_opacity_clamps_to_readable_floor() {
        assert_eq!(normalize_window_opacity(0.0), WINDOW_OPACITY_MIN);
        assert_eq!(normalize_window_opacity(0.09), WINDOW_OPACITY_MIN);
        assert_eq!(normalize_window_opacity(-1.0), WINDOW_OPACITY_MIN);
    }

    /// 超过 1 没有意义，Win32 的 alpha 也只有 0-255。
    #[test]
    fn window_opacity_clamps_above_one() {
        assert_eq!(normalize_window_opacity(1.5), 1.0);
    }

    /// NaN/Infinity 来自前端脏存档，必须回落到不透明而不是传播给 Win32。
    #[test]
    fn window_opacity_rejects_non_finite_values() {
        assert_eq!(normalize_window_opacity(f64::NAN), 1.0);
        assert_eq!(normalize_window_opacity(f64::INFINITY), 1.0);
        assert_eq!(normalize_window_opacity(f64::NEG_INFINITY), 1.0);
    }
}
