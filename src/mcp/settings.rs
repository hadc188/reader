//! MCP 配置持久化: 与 `web-settings.json` 一样放在便携数据目录, 只有启用与端口两项。
//!
//! 不做账号体系: 服务只听回环, 本机能访问端口的进程本来就能读同一个 `data/`。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 默认端口。1122 给了 Web 阅读, 这里顺延一个, 与 issue 里那张截图的默认值一致。
pub const DEFAULT_PORT: u16 = 1123;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    /// 是否启用 MCP 服务。
    #[serde(default)]
    pub enabled: bool,
    /// 监听端口。
    #[serde(default = "default_port")]
    pub port: u16,
}

fn default_port() -> u16 {
    DEFAULT_PORT
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PORT,
        }
    }
}

impl McpSettings {
    pub fn load(path: &Path) -> Self {
        let Ok(text) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        match serde_json::from_str(&text) {
            Ok(settings) => settings,
            Err(err) => {
                // 与 web-settings 同样的取舍: 静默回落会让用户看到"MCP 自己关了"
                // 却毫无线索, 留一条日志。
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "mcp settings 解析失败, 已回落到默认值(MCP 服务关闭)"
                );
                Self::default()
            }
        }
    }

    /// 原子写: 先写同目录临时文件, 再 rename 覆盖。理由见 `WebSettings::save`。
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let body = serde_json::to_string_pretty(self)?;
        let tmp = path.with_extension(format!("json.tmp-{}", std::process::id()));
        std::fs::write(&tmp, body)?;
        match std::fs::rename(&tmp, path) {
            Ok(()) => Ok(()),
            Err(err) => {
                let _ = std::fs::remove_file(&tmp);
                Err(err.into())
            }
        }
    }

    /// 转成服务器所需的运行时选项。
    pub fn to_options(&self) -> super::McpOptions {
        super::McpOptions { port: self.port }
    }
}

/// 配置文件的固定位置。
pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("mcp-settings.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("reader-mcp-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn defaults_are_off_with_readme_port() {
        let s = McpSettings::default();
        assert!(!s.enabled);
        assert_eq!(s.port, DEFAULT_PORT);
    }

    #[test]
    fn missing_file_falls_back_to_defaults() {
        let s = McpSettings::load(Path::new("does-not-exist-mcp.json"));
        assert!(!s.enabled);
        assert_eq!(s.port, DEFAULT_PORT);
    }

    /// 旧版配置里的 `token` 必须被忽略而不是报错 —— 升级后不能突然变成"未启用"。
    #[test]
    fn legacy_token_field_is_ignored() {
        let dir = temp_dir("legacy");
        let path = dir.join("mcp-settings.json");
        std::fs::write(
            &path,
            r#"{"enabled":true,"port":9000,"token":"deadbeef"}"#,
        )
        .unwrap();

        let loaded = McpSettings::load(&path);
        assert!(loaded.enabled);
        assert_eq!(loaded.port, 9000);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn roundtrips_through_disk() {
        let dir = temp_dir("cfg");
        let path = dir.join("mcp-settings.json");

        let settings = McpSettings {
            enabled: true,
            port: 1234,
        };
        settings.save(&path).unwrap();

        let loaded = McpSettings::load(&path);
        assert!(loaded.enabled);
        assert_eq!(loaded.port, 1234);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_file_falls_back_to_defaults() {
        let dir = temp_dir("bad");
        let path = dir.join("mcp-settings.json");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(!McpSettings::load(&path).enabled);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 原子写: 保存成功后目录里只该有目标文件, 不该有 `.tmp-*` 残留。
    #[test]
    fn save_leaves_no_temp_files_behind() {
        let dir = temp_dir("atomic");
        let path = dir.join("mcp-settings.json");

        McpSettings {
            enabled: true,
            port: 4321,
        }
        .save(&path)
        .unwrap();

        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect();
        assert_eq!(names, vec!["mcp-settings.json".to_string()]);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
