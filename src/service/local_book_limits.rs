//! 本地书籍导入大小限制。
//!
//! TXT / EPUB / PDF 的默认上限分别是 50 / 80 / 100 MiB。它们以前是编译期
//! 常量，这里改为 `local-book-limits.json` 里的可配置项，设置页可以修改，
//! 不用重新编译。默认值保持与旧版本一致，升级后行为不变。
//!
//! 这里只管**原始文件**大小。EPUB 解压后的体积、单条目大小与条目数仍是
//! 固定安全边界（见 `local_epub_book.rs`），不随本配置放大。
//!
//! 配置文件放在便携数据目录（与 `web-settings.json` 同级），而不是
//! Tauri 的 app config 目录 —— 拷走一个文件夹仍然能带走全部设置。

use crate::error::error::AppError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

pub const DEFAULT_TXT_LIMIT_MB: u64 = 50;
pub const DEFAULT_EPUB_LIMIT_MB: u64 = 80;
pub const DEFAULT_PDF_LIMIT_MB: u64 = 100;

/// 可调上限的硬边界。
///
/// 上传路径会把整本书读进内存后再解析；把配置做成"无上限"等于把 OOM 的
/// 开关交给用户。1 GiB 对单本电子书足够宽裕，也把内存风险框在可控范围。
pub const MIN_LOCAL_BOOK_LIMIT_MB: u64 = 1;
pub const MAX_LOCAL_BOOK_LIMIT_MB: u64 = 1024;

/// 三种本地书格式共用的最大上传体积（路由层硬上限，不是当前生效值）。
pub const MAX_LOCAL_BOOK_UPLOAD_BYTES: usize = MAX_LOCAL_BOOK_LIMIT_MB as usize * 1024 * 1024;

pub const LOCAL_BOOK_LIMITS_FILE: &str = "local-book-limits.json";

const BYTES_PER_MB: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalBookFormat {
    Txt,
    Epub,
    Pdf,
}

impl LocalBookFormat {
    pub fn label(self) -> &'static str {
        match self {
            Self::Txt => "TXT",
            Self::Epub => "EPUB",
            Self::Pdf => "PDF",
        }
    }
}

/// 各格式单文件大小上限（MB）。字段可缺省，缺省时回落到旧的默认值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalBookLimits {
    pub txt_mb: u64,
    pub epub_mb: u64,
    pub pdf_mb: u64,
}

impl Default for LocalBookLimits {
    fn default() -> Self {
        Self {
            txt_mb: DEFAULT_TXT_LIMIT_MB,
            epub_mb: DEFAULT_EPUB_LIMIT_MB,
            pdf_mb: DEFAULT_PDF_LIMIT_MB,
        }
    }
}

impl LocalBookLimits {
    pub fn validate(&self) -> Result<(), String> {
        for (label, value) in [
            (LocalBookFormat::Txt.label(), self.txt_mb),
            (LocalBookFormat::Epub.label(), self.epub_mb),
            (LocalBookFormat::Pdf.label(), self.pdf_mb),
        ] {
            if !(MIN_LOCAL_BOOK_LIMIT_MB..=MAX_LOCAL_BOOK_LIMIT_MB).contains(&value) {
                return Err(format!(
                    "{label} 上限需为 {}–{} MB 之间的整数",
                    MIN_LOCAL_BOOK_LIMIT_MB, MAX_LOCAL_BOOK_LIMIT_MB
                ));
            }
        }
        Ok(())
    }

    pub fn limit_mb(&self, format: LocalBookFormat) -> u64 {
        match format {
            LocalBookFormat::Txt => self.txt_mb,
            LocalBookFormat::Epub => self.epub_mb,
            LocalBookFormat::Pdf => self.pdf_mb,
        }
    }

    pub fn limit_bytes(&self, format: LocalBookFormat) -> usize {
        megabytes_to_bytes(self.limit_mb(format))
    }

    pub fn too_large_message(&self, format: LocalBookFormat) -> String {
        too_large_message(format, self.limit_bytes(format))
    }
}

pub fn megabytes_to_bytes(megabytes: u64) -> usize {
    usize::try_from(megabytes.saturating_mul(BYTES_PER_MB as u64)).unwrap_or(usize::MAX)
}

/// 统一的超限提示，三条上传路径（桌面单文件、文件夹、Web 上传）共用。
pub fn too_large_message(format: LocalBookFormat, max_bytes: usize) -> String {
    format!(
        "{} 文件不能超过 {}MB",
        format.label(),
        max_bytes / BYTES_PER_MB
    )
}

/// 运行期保存当前上限，并在修改时原子落盘。
#[derive(Clone)]
pub struct LocalBookLimitsService {
    path: PathBuf,
    current: Arc<RwLock<LocalBookLimits>>,
}

impl LocalBookLimitsService {
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        let path = data_dir.as_ref().join(LOCAL_BOOK_LIMITS_FILE);
        let loaded = load_limits(&path);
        Self {
            path,
            current: Arc::new(RwLock::new(loaded)),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn current(&self) -> LocalBookLimits {
        self.current
            .read()
            .map(|limits| *limits)
            .unwrap_or_default()
    }

    /// 校验、落盘、再切换运行期值。写失败时保留旧值，界面不会显示一个
    /// 没有真正保存成功的配置。
    pub fn apply(&self, limits: LocalBookLimits) -> Result<LocalBookLimits, AppError> {
        limits
            .validate()
            .map_err(|message| AppError::BadRequest(message.to_string()))?;

        let body =
            serde_json::to_string_pretty(&limits).map_err(|err| AppError::Internal(err.into()))?;
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|err| AppError::Internal(err.into()))?;
        }
        // 与 web-settings.json 一样原子替换，避免进程中途退出留下截断的 JSON。
        let tmp = self
            .path
            .with_extension(format!("json.tmp-{}", std::process::id()));
        fs::write(&tmp, body).map_err(|err| AppError::Internal(err.into()))?;
        if let Err(err) = fs::rename(&tmp, &self.path) {
            let _ = fs::remove_file(&tmp);
            return Err(AppError::Internal(err.into()));
        }

        let mut current = self
            .current
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *current = limits;
        Ok(limits)
    }
}

fn load_limits(path: &Path) -> LocalBookLimits {
    let Ok(text) = fs::read_to_string(path) else {
        return LocalBookLimits::default();
    };
    match serde_json::from_str::<LocalBookLimits>(&text) {
        Ok(limits) => match limits.validate() {
            Ok(()) => limits,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "local book limits are out of range, falling back to defaults"
                );
                LocalBookLimits::default()
            }
        },
        Err(err) => {
            tracing::warn!(
                path = %path.display(),
                error = %err,
                "failed to parse local book limits, falling back to defaults"
            );
            LocalBookLimits::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "reader-local-book-limits-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn defaults_keep_the_historic_upload_limits() {
        let limits = LocalBookLimits::default();
        assert_eq!(limits.txt_mb, 50);
        assert_eq!(limits.epub_mb, 80);
        assert_eq!(limits.pdf_mb, 100);
        assert_eq!(limits.limit_bytes(LocalBookFormat::Txt), 50 * 1024 * 1024);
        assert_eq!(limits.limit_bytes(LocalBookFormat::Epub), 80 * 1024 * 1024);
        assert_eq!(limits.limit_bytes(LocalBookFormat::Pdf), 100 * 1024 * 1024);
        assert!(limits.validate().is_ok());
    }

    #[test]
    fn custom_limit_changes_bytes_and_error_message_per_format() {
        let limits = LocalBookLimits {
            txt_mb: 12,
            epub_mb: 200,
            pdf_mb: 300,
        };
        assert!(limits.validate().is_ok());
        assert_eq!(limits.limit_bytes(LocalBookFormat::Epub), 200 * 1024 * 1024);
        assert_eq!(
            limits.too_large_message(LocalBookFormat::Epub),
            "EPUB 文件不能超过 200MB"
        );
        assert_eq!(
            limits.too_large_message(LocalBookFormat::Txt),
            "TXT 文件不能超过 12MB"
        );
    }

    #[test]
    fn validate_rejects_out_of_range_values_with_format_name() {
        let mut limits = LocalBookLimits::default();
        limits.epub_mb = 0;
        let message = limits.validate().unwrap_err();
        assert!(message.contains("EPUB"), "{message}");
        assert!(message.contains("1–1024"), "{message}");

        limits = LocalBookLimits::default();
        limits.pdf_mb = MAX_LOCAL_BOOK_LIMIT_MB + 1;
        assert!(limits.validate().unwrap_err().contains("PDF"));
    }

    #[test]
    fn missing_or_corrupt_file_falls_back_to_defaults() {
        let dir = temp_dir("fallback");
        let path = dir.join(LOCAL_BOOK_LIMITS_FILE);
        assert_eq!(load_limits(&path), LocalBookLimits::default());

        fs::write(&path, "{ not json").unwrap();
        assert_eq!(load_limits(&path), LocalBookLimits::default());

        fs::write(&path, r#"{"epubMb": 0}"#).unwrap();
        assert_eq!(load_limits(&path), LocalBookLimits::default());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn partial_file_keeps_defaults_for_missing_fields() {
        let dir = temp_dir("partial");
        fs::write(dir.join(LOCAL_BOOK_LIMITS_FILE), r#"{"epubMb": 200}"#).unwrap();
        let limits = LocalBookLimitsService::new(&dir).current();
        assert_eq!(limits.txt_mb, DEFAULT_TXT_LIMIT_MB);
        assert_eq!(limits.epub_mb, 200);
        assert_eq!(limits.pdf_mb, DEFAULT_PDF_LIMIT_MB);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_persists_and_updates_the_runtime_value() {
        let dir = temp_dir("apply");
        let service = LocalBookLimitsService::new(&dir);
        let next = LocalBookLimits {
            txt_mb: 60,
            epub_mb: 800,
            pdf_mb: 500,
        };
        service.apply(next).unwrap();
        assert_eq!(service.current(), next);
        // 新实例从磁盘读回同一份配置。
        assert_eq!(LocalBookLimitsService::new(&dir).current(), next);

        // 原子写不留下临时文件。
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![LOCAL_BOOK_LIMITS_FILE.to_string()]);

        // 非法值不会覆盖已生效的配置。
        let invalid = LocalBookLimits { epub_mb: 0, ..next };
        assert!(service.apply(invalid).is_err());
        assert_eq!(service.current(), next);
        let _ = fs::remove_dir_all(&dir);
    }
}
