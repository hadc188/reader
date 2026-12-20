//! WebView2 失活时的内存降级。
//!
//! `MemoryUsageTargetLevel::Low` 只请求浏览器回收缓存并换出可回收内存，
//! 不会暂停脚本或定时器；窗口重新激活时必须显式恢复 `Normal`。

use reader_rust::api::commands::window::{
    apply_webview_memory_level, trim_backend_caches, trim_process_heap, WebviewMemoryLevel,
};
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Copy)]
pub(crate) enum MemoryLevel {
    Normal,
    Low,
}

pub(crate) fn apply(window: &WebviewWindow, level: MemoryLevel) {
    let target = match level {
        MemoryLevel::Normal => WebviewMemoryLevel::Normal,
        MemoryLevel::Low => WebviewMemoryLevel::Low,
    };
    apply_webview_memory_level(window, target);
    if matches!(level, MemoryLevel::Low) {
        if let Some(state) = window.app_handle().try_state::<reader_rust::api::AppState>() {
            let state = state.inner().clone();
            tauri::async_runtime::spawn(async move {
                trim_backend_caches(&state).await;
                trim_process_heap();
            });
        } else {
            trim_process_heap();
        }
    }
}


