//! MCP 运行时控制: 启停、状态查询、配置应用。
//!
//! **改配置必须重启监听** —— 只落盘不重启会"显示已开启却连不上"; 新配置起不来时
//! 回滚到旧配置并尽力拉回旧服务。锁只包"取旧句柄/存新句柄"两步, 中间不跨 await。

use super::settings::{settings_path, McpSettings};
use super::McpServer;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;

/// 运行中的 MCP 服务槽位 + 数据目录。
pub struct McpState {
    server: Mutex<Option<McpServer>>,
    data_dir: PathBuf,
}

impl McpState {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            server: Mutex::new(None),
            data_dir,
        }
    }

    pub fn data_dir(&self) -> &PathBuf {
        &self.data_dir
    }

    pub fn is_running(&self) -> bool {
        self.server.lock().map(|slot| slot.is_some()).unwrap_or(false)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    /// 可直接贴进客户端配置的地址。未运行时为 `None`。
    pub endpoint: Option<String>,
    /// 已注册的工具名, 设置页直接展示, 免得用户去翻文档。
    pub tools: Vec<&'static str>,
    /// 启动失败原因(端口被占用等)。前端要如实展示, 否则用户只看到开关弹回去。
    pub error: Option<String>,
}

impl McpStatus {
    fn build(settings: &McpSettings, running: bool, error: Option<String>) -> Self {
        let endpoint = if running {
            Some(format!("http://127.0.0.1:{}/mcp", settings.port))
        } else {
            None
        };
        Self {
            enabled: settings.enabled,
            running,
            port: settings.port,
            endpoint,
            tools: super::tools::names(),
            error,
        }
    }
}

pub fn status(state: &McpState) -> McpStatus {
    let settings = McpSettings::load(&settings_path(state.data_dir()));
    McpStatus::build(&settings, state.is_running(), None)
}

fn take_and_stop(slot: &Mutex<Option<McpServer>>) {
    let taken = slot.lock().ok().and_then(|mut guard| guard.take());
    if let Some(server) = taken {
        server.stop();
    }
}

impl McpState {
    /// 按给定设置启动服务(若已启用); `enabled == false` 时**无条件先停掉旧服务**。
    /// 理由同 `server::control`: 开关的语义必须是"关掉 = 停止监听"。
    async fn start(&self, app_state: &crate::api::AppState, settings: &McpSettings) -> Result<(), String> {
        take_and_stop(&self.server);

        if !settings.enabled {
            tracing::info!("mcp disabled, stopped listening");
            return Ok(());
        }

        let options = settings.to_options();
        options.validate()?;

        let server = McpServer::start(app_state.clone(), options)
            .await
            .map_err(|err| format!("{err:#}"))?;
        if let Ok(mut slot) = self.server.lock() {
            *slot = Some(server);
        }
        Ok(())
    }
}

/// 应用一组新设置: 落盘并重启服务。
pub async fn apply(
    state: &McpState,
    app_state: &crate::api::AppState,
    settings: McpSettings,
) -> McpStatus {
    let path = settings_path(state.data_dir());
    let previous = McpSettings::load(&path);

    // 先落盘: 即使启动失败, 用户下次看到的也是他刚填的值。
    if let Err(err) = settings.save(&path) {
        let mut status = McpStatus::build(&previous, state.is_running(), None);
        status.error = Some(format!("保存配置失败: {err}"));
        return status;
    }

    match state.start(app_state, &settings).await {
        Ok(()) => McpStatus::build(&settings, state.is_running(), None),
        Err(err) => {
            let _ = previous.save(&path);
            let restore = state.start(app_state, &previous).await;
            let mut status = McpStatus::build(&previous, state.is_running(), None);
            status.error = Some(match restore {
                Ok(()) => err,
                Err(restore_err) => format!("{err}；恢复原设置也失败: {restore_err}"),
            });
            status
        }
    }
}

/// 启动时按已保存的配置自动开启(仅当上次是启用状态)。
///
/// 失败不能拦住应用启动 —— MCP 只是附加能力, 桌面端必须可用。
pub async fn autostart(state: &McpState, app_state: &crate::api::AppState) {
    let settings = McpSettings::load(&settings_path(state.data_dir()));
    if !settings.enabled {
        return;
    }
    if let Err(err) = state.start(app_state, &settings).await {
        tracing::warn!("mcp autostart failed: {err}");
        eprintln!("阅读：MCP 服务启动失败：{err}");
    }
}

// ───────────────────────── IPC 命令 ─────────────────────────
//
// 与 Web 访问的命令一起注册在 `crate::api::invoke_handler()` 里。

/// 读取 MCP 服务的当前状态。
#[tauri::command]
pub fn get_mcp_status(state: tauri::State<'_, McpState>) -> McpStatus {
    status(&state)
}

/// 保存并应用新的 MCP 设置。
#[tauri::command]
pub async fn apply_mcp_settings(
    state: tauri::State<'_, McpState>,
    app_state: tauri::State<'_, crate::api::AppState>,
    settings: McpSettings,
) -> Result<McpStatus, String> {
    Ok(apply(&state, &app_state, settings).await)
}
