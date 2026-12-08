//! MCP 书源调试服务: 进程内 HTTP 服务, 定位同 `crate::server` —— 只做协议适配。
//!
//! - 四个只读工具 + 一个写工具; 写必须"预演 diff → 显式 confirm", 因为它等于
//!   允许客户端往本进程注入 `js:` 脚本。
//! - 不做鉴权, 只听 127.0.0.1: 能连本机端口的进程本来就能读同一个 `data/`。
//! - Streamable HTTP 无状态, 不签发 `Mcp-Session-Id`。

pub mod control;
pub mod protocol;
pub mod router;
pub mod settings;
pub mod tools;

use crate::api::AppState;
use std::net::SocketAddr;

/// MCP 服务的运行时配置。
#[derive(Debug, Clone)]
pub struct McpOptions {
    /// 监听端口。0 表示让系统分配(仅用于测试)。
    pub port: u16,
}

impl Default for McpOptions {
    fn default() -> Self {
        Self {
            port: settings::DEFAULT_PORT,
        }
    }
}

impl McpOptions {
    /// 校验配置是否可用于启动。
    pub fn validate(&self) -> Result<(), String> {
        if self.port == 0 {
            return Err("端口不能为 0".to_string());
        }
        Ok(())
    }

    fn bind_addr(&self) -> SocketAddr {
        SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, self.port))
    }
}

/// 已启动的 MCP 服务句柄。丢弃时不会自动停机 —— 调用方需显式 `stop`。
pub struct McpServer {
    shutdown: tokio::sync::oneshot::Sender<()>,
    /// 实际监听地址(端口为 0 时由系统分配, 通过它取回真实端口)。
    pub addr: SocketAddr,
}

impl McpServer {
    /// 启动 HTTP 服务, 返回后已在后台运行。
    ///
    /// 不校验配置(交给 `control::start`); 保留端口 0 是为了测试能取回系统分配的端口。
    /// bind 走 `server::bind_with_retry`, 避免刚释放的端口 `AddrInUse`。
    pub async fn start(state: AppState, options: McpOptions) -> anyhow::Result<Self> {
        let listener = crate::server::bind_with_retry(options.bind_addr()).await?;
        let addr = listener.local_addr()?;
        tracing::info!("mcp server listening on http://{addr}/mcp");

        let app = router::build(state, options);
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();

        tokio::spawn(async move {
            let server = axum::serve(listener, app).with_graceful_shutdown(async {
                let _ = rx.await;
            });
            if let Err(err) = server.await {
                tracing::error!("mcp server stopped: {err}");
            } else {
                tracing::info!("mcp server shut down");
            }
        });

        Ok(Self {
            shutdown: tx,
            addr,
        })
    }

    /// 停机并等待监听释放, 同 `WebServer::stop`: 独立线程轮询, 最多 2 秒。
    pub fn stop(self) {
        let Self { shutdown, addr } = self;
        let _ = shutdown.send(());

        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while std::time::Instant::now() < deadline {
                if std::net::TcpListener::bind(addr).is_ok() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            tracing::warn!("mcp port {addr} still in use after stop");
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_zero_is_rejected() {
        let options = McpOptions { port: 0 };
        assert!(options.validate().is_err());
    }

    #[test]
    fn a_normal_port_passes_validation() {
        let options = McpOptions {
            port: settings::DEFAULT_PORT,
        };
        assert!(options.validate().is_ok());
    }

    #[test]
    fn binds_loopback_even_with_a_valid_port() {
        let options = McpOptions { port: 1123 };
        assert!(options.bind_addr().ip().is_loopback());
    }
}
