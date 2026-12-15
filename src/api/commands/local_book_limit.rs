use crate::api::AppState;
use crate::error::error::AppError;
use crate::service::local_book_limits::{
    LocalBookLimits, MAX_LOCAL_BOOK_LIMIT_MB, MIN_LOCAL_BOOK_LIMIT_MB,
};
use serde::Serialize;

/// 设置页需要的完整状态：当前值、默认值和输入范围。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBookLimitStatus {
    pub limits: LocalBookLimits,
    pub defaults: LocalBookLimits,
    pub min_mb: u64,
    pub max_mb: u64,
}

fn status(limits: LocalBookLimits) -> LocalBookLimitStatus {
    LocalBookLimitStatus {
        limits,
        defaults: LocalBookLimits::default(),
        min_mb: MIN_LOCAL_BOOK_LIMIT_MB,
        max_mb: MAX_LOCAL_BOOK_LIMIT_MB,
    }
}

/// 读取当前本地书籍导入上限。
#[tauri::command]
pub fn get_local_book_limit_settings(state: tauri::State<'_, AppState>) -> LocalBookLimitStatus {
    status(state.local_book_limits.current())
}

/// 校验并保存新的本地书籍导入上限；保存成功后立即对后续导入生效。
#[tauri::command]
pub fn apply_local_book_limit_settings(
    state: tauri::State<'_, AppState>,
    settings: LocalBookLimits,
) -> Result<LocalBookLimitStatus, AppError> {
    let applied = state.local_book_limits.apply(settings)?;
    Ok(status(applied))
}
