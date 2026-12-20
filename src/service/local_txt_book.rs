use crate::error::error::AppError;
use crate::model::{book::Book, book_chapter::BookChapter};
use crate::service::json_document_service::JsonDocumentService;
use crate::service::local_txt_default_rules::default_txt_toc_rules;
use crate::util::hash::md5_hex;
use encoding_rs::GB18030;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;

pub const LOCAL_TXT_ORIGIN: &str = "local-txt";
pub const LOCAL_TXT_ORIGIN_NAME: &str = "本地 TXT";
const LOCAL_BOOK_DIR: &str = "local_books";
const LOCAL_TXT_HASH_LEN: usize = 32;
const TXT_TOC_RULE_NAMESPACE: &str = "settings";
const TXT_TOC_RULE_NAME: &str = "txt_toc_rules.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TxtTocRule {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub rule: String,
    #[serde(default)]
    pub example: String,
    #[serde(default = "default_true")]
    pub enable: bool,
    #[serde(default)]
    pub order: i64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTxtChapter {
    pub title: String,
    pub url: String,
    pub index: i32,
    pub start: usize,
    pub end: usize,
    pub content: String,
    pub is_volume: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTxtChapter {
    title: String,
    url: String,
    index: i32,
    start: usize,
    end: usize,
    /// 旧版索引里没有这个字段（issue #33 之前），缺省按 false 读，
    /// 不要让它把整份 `chapters.json` 变成无法反序列化。
    #[serde(default)]
    is_volume: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTxtIndex {
    book_url: String,
    name: String,
    file_name: String,
    byte_len: usize,
    char_len: usize,
    chapters: Vec<StoredTxtChapter>,
}

pub fn is_local_txt_origin(value: &str) -> bool {
    value.trim() == LOCAL_TXT_ORIGIN
}

pub fn is_local_txt_url(value: &str) -> bool {
    value.trim().starts_with("local-txt:")
}

pub fn build_chapter_url(book_url: &str, index: usize) -> String {
    format!("{}#{}", book_url.trim_end_matches('#'), index)
}

/// 章节区间(不含正文)。导入只需要它, 不必把整本正文按章复制一遍。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TxtChapterRange {
    pub title: String,
    pub url: String,
    pub index: i32,
    pub start: usize,
    pub end: usize,
    /// 卷标题（`第一卷` / `第二部` 之类），正文天然为空。
    ///
    /// 这类行要单独成章用于分卷导航，但**不能**被当成"正文解析失败"。legado 用
    /// 同一个概念（`BookChapter.isVolume`）把它渲染成居中的大标题空白页；
    /// 缺了这个标记，空正文会一路冒到前端，变成「书源正文解析为空」的假报错
    /// （issue #33）。
    pub is_volume: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RebuiltTxtToc {
    pub chapter_count: usize,
    pub latest_chapter_title: Option<String>,
}

pub fn parse_txt_chapters(book_url: &str, text: &str) -> Vec<ParsedTxtChapter> {
    parse_txt_chapter_ranges(book_url, text)
        .into_iter()
        .map(|range| ParsedTxtChapter {
            content: text[range.start..range.end].to_string(),
            title: range.title,
            url: range.url,
            index: range.index,
            start: range.start,
            end: range.end,
            is_volume: range.is_volume,
        })
        .collect()
}

/// 只解析章节标题与字符区间, 不复制正文。
///
/// 导入路径用它: 旧实现顺手为每章 `to_string()` 一份正文却从不用(索引只存区间),
/// 一本几十 MB 的 TXT 等于白白多复制一整本书。
pub fn parse_txt_chapter_ranges(book_url: &str, text: &str) -> Vec<TxtChapterRange> {
    parse_txt_chapter_ranges_with_rules(book_url, text, &[])
}

pub fn parse_txt_chapter_ranges_with_rules(
    book_url: &str,
    text: &str,
    rules: &[TxtTocRule],
) -> Vec<TxtChapterRange> {
    let mut custom_rules = rules
        .iter()
        .filter(|rule| rule.enable && !rule.rule.trim().is_empty())
        .collect::<Vec<_>>();
    custom_rules.sort_by_key(|rule| rule.order);
    for rule in custom_rules {
        if let Some(chapters) = parse_with_custom_toc_rule(book_url, text, rule) {
            return chapters;
        }
    }
    let Some(heading_re) = chapter_heading_regex() else {
        return fallback_range(book_url, text);
    };
    let mut headings: Vec<(usize, usize, String)> = Vec::new();
    let mut offset = 0usize;
    while offset < text.len() {
        let remaining = &text[offset..];
        let line_len = remaining
            .find(['\r', '\n'])
            .unwrap_or(remaining.len());
        let raw_line = &remaining[..line_len];
        let title = raw_line.trim();
        let content_len = raw_line.len();
        if is_chapter_heading(title, &heading_re) || is_bracketed_heading(title, &heading_re) {
            let leading_ws = raw_line.len().saturating_sub(raw_line.trim_start().len());
            headings.push((offset + leading_ws, offset + content_len, title.to_string()));
        }
        let line_break_len = if remaining[line_len..].starts_with("\r\n") {
            2
        } else if line_len < remaining.len() {
            1
        } else {
            0
        };
        offset += line_len + line_break_len;
    }

    if headings.is_empty() {
        return fallback_range(book_url, text);
    }

    let mut chapters = Vec::new();
    let first_start = headings[0].0;
    if text[..first_start].trim().len() > 0 {
        chapters.push(TxtChapterRange {
            title: "序章".to_string(),
            url: build_chapter_url(book_url, 0),
            index: 0,
            start: 0,
            end: trim_chapter_end(text, first_start),
            is_volume: false,
        });
    }

    for (heading_index, (title_start, title_end, title)) in headings.iter().enumerate() {
        let content_start = skip_line_break(text, *title_end);
        let next_start = headings
            .get(heading_index + 1)
            .map(|(start, _, _)| *start)
            .unwrap_or(text.len());
        let end = trim_chapter_end(text, next_start).max(content_start);
        let index = chapters.len() as i32;
        // 只有"标题看起来是卷 + 区间里确实没有正文"才算卷章。单看空正文不够：
        // 「第一章」后面紧跟「第二章」时前一章也是空的，那多半是源文件本身缺内容，
        // 不能悄悄当成卷标题放过去（用户会以为是排版问题而不是书的问题）。
        let is_volume = end == content_start && is_volume_title(title);
        chapters.push(TxtChapterRange {
            title: title.clone(),
            url: build_chapter_url(book_url, index as usize),
            index,
            start: content_start,
            end,
            is_volume,
        });
        if *title_start >= text.len() {
            break;
        }
    }

    if chapters.is_empty() {
        fallback_range(book_url, text)
    } else {
        chapters
    }
}

pub fn decode_txt_bytes(bytes: &[u8]) -> String {
    decode_txt_bytes_borrowed(bytes).into_owned()
}

/// 解码 TXT 字节；合法 UTF-8 直接借用，其余按 BOM/GB18030 解码。
pub fn decode_txt_bytes_borrowed(bytes: &[u8]) -> std::borrow::Cow<'_, str> {
    use std::borrow::Cow;
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Cow::Owned(String::from_utf8_lossy(&bytes[3..]).into_owned());
    }
    match std::str::from_utf8(bytes) {
        Ok(value) => Cow::Borrowed(value),
        Err(_) => {
            let (decoded, _, _) = GB18030.decode(bytes);
            decoded
        }
    }
}

struct PreparedTxtImport {
    book_url: String,
    index: StoredTxtIndex,
    index_json: String,
    text_bytes: Vec<u8>,
}

/// TXT 导入的纯计算部分，由 blocking 池执行。
fn prepare_txt_import(
    user_ns: &str,
    identity: Option<&str>,
    safe_file_name: &str,
    bytes: Vec<u8>,
    rules: &[TxtTocRule],
) -> Result<PreparedTxtImport, AppError> {
    let byte_len = bytes.len();
    let has_bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
    let decoded = decode_txt_bytes_borrowed(&bytes);
    if decoded.trim().is_empty() {
        return Err(AppError::BadRequest("TXT 文件内容不能为空".to_string()));
    }
    let content_hash = md5_hex(decoded.as_ref());
    let hash = match identity {
        Some(identity) => md5_hex(&format!(
            "{}:{}:{}:{}",
            user_ns, identity, safe_file_name, content_hash
        )),
        None => md5_hex(&format!("{}:{}:{}", user_ns, safe_file_name, content_hash)),
    };
    let book_url = format!("{}:{}", LOCAL_TXT_ORIGIN, hash);
    let chapters = parse_txt_chapter_ranges_with_rules(&book_url, decoded.as_ref(), rules);
    let char_len = decoded.chars().count();
    let index = StoredTxtIndex {
        book_url: book_url.clone(),
        name: book_name_from_file_name(safe_file_name),
        file_name: safe_file_name.to_string(),
        byte_len,
        char_len,
        chapters: chapters
            .into_iter()
            .map(|chapter| StoredTxtChapter {
                title: chapter.title,
                url: chapter.url,
                index: chapter.index,
                start: chapter.start,
                end: chapter.end,
                is_volume: chapter.is_volume,
            })
            .collect(),
    };
    let index_json =
        serde_json::to_string_pretty(&index).map_err(|e| AppError::Internal(e.into()))?;
    let text_bytes = if let std::borrow::Cow::Owned(owned) = decoded {
        owned.into_bytes()
    } else if has_bom {
        // BOM 分支已由前面转为 Owned，这里只是兜底。
        bytes[3..].to_vec()
    } else {
        // 合法 UTF-8 无 BOM，直接复用原字节。
        bytes
    };
    Ok(PreparedTxtImport {
        book_url,
        index,
        index_json,
        text_bytes,
    })
}

pub fn sanitize_txt_file_name(file_name: &str) -> String {
    let name = Path::new(file_name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("book.txt")
        .trim()
        .to_string();
    if name.is_empty() {
        "book.txt".to_string()
    } else {
        name
    }
}

pub fn book_name_from_file_name(file_name: &str) -> String {
    let safe = sanitize_txt_file_name(file_name);
    Path::new(&safe)
        .file_stem()
        .and_then(|value| value.to_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("本地小说")
        .to_string()
}

pub fn validate_txt_upload(file_name: &str, byte_len: usize) -> Result<(), AppError> {
    let safe = sanitize_txt_file_name(file_name);
    if !safe.to_lowercase().ends_with(".txt") {
        return Err(AppError::BadRequest("仅支持上传 .txt 文件".to_string()));
    }
    if byte_len == 0 {
        return Err(AppError::BadRequest("TXT 文件不能为空".to_string()));
    }
    Ok(())
}

#[derive(Clone)]
pub struct LocalTxtBookService {
    storage_dir: PathBuf,
    document_service: Option<Arc<JsonDocumentService>>,
    /// 已解析的章节目录缓存。
    ///
    /// 本地 TXT 每翻一章都要按章号查区间，而 `chapters.json` 是一份可能上千章的
    /// JSON（几百 KB）。每次正文请求都读文件 + 反序列化一遍，本地书"瞬间翻页"
    /// 的体验就没了。目录只在导入/删除时变化，按 book_url 失效即可。
    indexes: Arc<tokio::sync::Mutex<HashMap<String, Arc<StoredTxtIndex>>>>,
}

/// 同时缓存的本地 TXT 目录数量上限。目录本身是几千章的小结构，留几本足够覆盖
/// "在几本书之间来回切"的场景，又不会让缓存无限增长。
const LOCAL_TXT_INDEX_CACHE_LIMIT: usize = 16;

impl LocalTxtBookService {
    pub fn new(storage_dir: impl AsRef<Path>) -> Self {
        Self {
            storage_dir: storage_dir.as_ref().to_path_buf(),
            document_service: None,
            indexes: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        }
    }

    pub fn with_document_service(
        storage_dir: impl AsRef<Path>,
        document_service: Arc<JsonDocumentService>,
    ) -> Self {
        Self {
            storage_dir: storage_dir.as_ref().to_path_buf(),
            document_service: Some(document_service),
            indexes: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        }
    }

    pub async fn import_txt_book(
        &self,
        user_ns: &str,
        file_name: &str,
        bytes: &[u8],
    ) -> Result<Book, AppError> {
        self.import_txt_book_owned(user_ns, file_name, bytes.to_vec())
            .await
    }

    /// 所有权版本，解析在 blocking 池执行。
    pub async fn import_txt_book_owned(
        &self,
        user_ns: &str,
        file_name: &str,
        bytes: Vec<u8>,
    ) -> Result<Book, AppError> {
        self.import_txt_book_owned_with_identity(user_ns, file_name, None, bytes)
            .await
    }

    /// 从文件夹批量导入时，用文件相对路径参与标识，避免不同子目录下的
    /// 同名同内容文件合并成同一本书。
    pub async fn import_txt_book_with_identity(
        &self,
        user_ns: &str,
        file_name: &str,
        identity: Option<&str>,
        bytes: &[u8],
    ) -> Result<Book, AppError> {
        self.import_txt_book_owned_with_identity(user_ns, file_name, identity, bytes.to_vec())
            .await
    }

    pub async fn import_txt_book_owned_with_identity(
        &self,
        user_ns: &str,
        file_name: &str,
        identity: Option<&str>,
        bytes: Vec<u8>,
    ) -> Result<Book, AppError> {
        validate_txt_upload(file_name, bytes.len())?;
        let safe_file_name = sanitize_txt_file_name(file_name);
        let rules = self.load_toc_rules().await;
        let user_ns_owned = user_ns.to_string();
        let identity_owned = identity.map(|value| value.to_string());
        // 避免阻塞 runtime。
        let prepared = tokio::task::spawn_blocking(move || {
            prepare_txt_import(
                &user_ns_owned,
                identity_owned.as_deref(),
                &safe_file_name,
                bytes,
                &rules,
            )
        })
        .await
        .map_err(|error| AppError::Internal(error.into()))??;

        let PreparedTxtImport {
            book_url,
            index,
            index_json,
            text_bytes,
        } = prepared;
        // 重新导入会复用 book_url，先作废旧索引缓存。
        self.invalidate_index(user_ns, &book_url).await;
        let book_dir = self.book_dir(user_ns, &book_url)?;
        fs::create_dir_all(&book_dir)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        fs::write(book_dir.join("book.txt"), text_bytes)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        fs::write(book_dir.join("chapters.json"), index_json)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;

        Ok(Book {
            name: index.name,
            author: "本地导入".to_string(),
            book_url: book_url.clone(),
            origin: LOCAL_TXT_ORIGIN.to_string(),
            origin_name: Some(LOCAL_TXT_ORIGIN_NAME.to_string()),
            toc_url: Some(book_url),
            can_update: Some(false),
            dur_chapter_index: Some(0),
            dur_chapter_pos: Some(0),
            total_chapter_num: Some(index.chapters.len() as i32),
            latest_chapter_title: index.chapters.last().map(|chapter| chapter.title.clone()),
            kind: Some("本地TXT".to_string()),
            word_count: Some(format!("{}字", index.char_len)),
            ..Book::default()
        })
    }

    async fn load_toc_rules(&self) -> Vec<TxtTocRule> {
        let mut rules = if let Some(document_service) = self.document_service.as_ref() {
            match document_service
                .read_list::<TxtTocRule>(TXT_TOC_RULE_NAMESPACE, TXT_TOC_RULE_NAME)
                .await
            {
                Ok(rules) => rules,
                Err(error) => {
                    tracing::warn!("failed to read local txt toc rules, using defaults: {error}");
                    Vec::new()
                }
            }
        } else {
            Vec::new()
        };
        if rules.is_empty() {
            rules = default_txt_toc_rules();
        }
        rules
    }

    pub async fn get_book_info(&self, user_ns: &str, book_url: &str) -> Result<Book, AppError> {
        let index = self.read_index(user_ns, book_url).await?;
        Ok(Book {
            name: index.name.clone(),
            author: "本地导入".to_string(),
            book_url: index.book_url.clone(),
            origin: LOCAL_TXT_ORIGIN.to_string(),
            origin_name: Some(LOCAL_TXT_ORIGIN_NAME.to_string()),
            toc_url: Some(index.book_url.clone()),
            can_update: Some(false),
            total_chapter_num: Some(index.chapters.len() as i32),
            latest_chapter_title: index.chapters.last().map(|chapter| chapter.title.clone()),
            kind: Some("本地TXT".to_string()),
            word_count: Some(format!("{}字", index.char_len)),
            ..Book::default()
        })
    }

    pub async fn get_chapter_list(
        &self,
        user_ns: &str,
        book_url: &str,
    ) -> Result<Vec<BookChapter>, AppError> {
        let index = self.read_index(user_ns, book_url).await?;
        Ok(index
            .chapters
            .iter()
            .map(|chapter| BookChapter {
                title: chapter.title.clone(),
                url: chapter.url.clone(),
                index: chapter.index,
                is_volume: chapter.is_volume,
                ..BookChapter::default()
            })
            .collect())
    }

    pub async fn rebuild_chapters_with_current_rules(
        &self,
        user_ns: &str,
        book_url: &str,
    ) -> Result<RebuiltTxtToc, AppError> {
        let book_dir = self.book_dir(user_ns, book_url)?;
        let text = match fs::read_to_string(book_dir.join("book.txt")).await {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(RebuiltTxtToc {
                    chapter_count: 0,
                    latest_chapter_title: None,
                });
            }
            Err(err) => return Err(map_local_txt_read_error(err)),
        };
        let old_index = self.read_index(user_ns, book_url).await?;
        let mut rules = if let Some(document_service) = self.document_service.as_ref() {
            match document_service
                .read_list::<TxtTocRule>(TXT_TOC_RULE_NAMESPACE, TXT_TOC_RULE_NAME)
                .await
            {
                Ok(rules) => rules,
                Err(error) => {
                    tracing::warn!("failed to read local txt toc rules, using defaults: {error}");
                    Vec::new()
                }
            }
        } else {
            Vec::new()
        };
        if rules.is_empty() {
            rules = default_txt_toc_rules();
        }
        let rebuilt = self
            .write_rebuilt_index(book_url, &book_dir, &text, &old_index, &rules)
            .await?;
        self.invalidate_index(user_ns, book_url).await;
        Ok(rebuilt)
    }

    pub async fn rebuild_chapters_with_rules(
        &self,
        user_ns: &str,
        book_url: &str,
        rules: &[TxtTocRule],
    ) -> Result<RebuiltTxtToc, AppError> {
        let book_dir = self.book_dir(user_ns, book_url)?;
        let text = fs::read_to_string(book_dir.join("book.txt"))
            .await
            .map_err(map_local_txt_read_error)?;
        let old_index = self.read_index(user_ns, book_url).await?;
        let rebuilt = self
            .write_rebuilt_index(book_url, &book_dir, &text, &old_index, rules)
            .await?;
        self.invalidate_index(user_ns, book_url).await;
        Ok(rebuilt)
    }

    async fn write_rebuilt_index(
        &self,
        book_url: &str,
        book_dir: &Path,
        text: &str,
        old_index: &StoredTxtIndex,
        rules: &[TxtTocRule],
    ) -> Result<RebuiltTxtToc, AppError> {
        let chapters = parse_txt_chapter_ranges_with_rules(book_url, text, rules);
        let stored = chapters
            .into_iter()
            .map(|chapter| StoredTxtChapter {
                title: chapter.title,
                url: chapter.url,
                index: chapter.index,
                start: chapter.start,
                end: chapter.end,
                is_volume: chapter.is_volume,
            })
            .collect::<Vec<_>>();
        let chapter_count = stored.len();
        let latest_chapter_title = stored.last().map(|chapter| chapter.title.clone());
        let index = StoredTxtIndex {
            book_url: old_index.book_url.clone(),
            name: old_index.name.clone(),
            file_name: old_index.file_name.clone(),
            byte_len: text.len(),
            char_len: text.chars().count(),
            chapters: stored,
        };
        let data =
            serde_json::to_string_pretty(&index).map_err(|e| AppError::Internal(e.into()))?;
        fs::write(book_dir.join("chapters.json"), data)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        Ok(RebuiltTxtToc {
            chapter_count,
            latest_chapter_title,
        })
    }

    pub async fn get_content(&self, user_ns: &str, chapter_url: &str) -> Result<String, AppError> {
        let (book_url, requested_index) = parse_chapter_url(chapter_url)?;
        let index = self.read_index(user_ns, &book_url).await?;
        let chapter = index
            .chapters
            .iter()
            .find(|chapter| chapter.index == requested_index)
            .ok_or_else(|| AppError::BadRequest("章节不存在".to_string()))?;
        if chapter.start > chapter.end {
            return Err(AppError::BadRequest("章节索引无效".to_string()));
        }
        // 只读取当前章节对应的字节区间。
        let path = self.book_dir(user_ns, &book_url)?.join("book.txt");
        let mut file = fs::File::open(path)
            .await
            .map_err(map_local_txt_read_error)?;
        use tokio::io::{AsyncReadExt, AsyncSeekExt};
        file.seek(std::io::SeekFrom::Start(chapter.start as u64))
            .await
            .map_err(map_local_txt_read_error)?;
        let mut buf = vec![0u8; chapter.end.saturating_sub(chapter.start)];
        file.read_exact(&mut buf)
            .await
            .map_err(|err| {
                if err.kind() == std::io::ErrorKind::UnexpectedEof {
                    AppError::BadRequest("章节索引无效".to_string())
                } else {
                    map_local_txt_read_error(err)
                }
            })?;
        String::from_utf8(buf).map_err(|_| AppError::BadRequest("章节索引无效".to_string()))
    }

    /// 本地正文文件是否存在（只 stat，不解析索引）。
    pub fn has_content_file(&self, user_ns: &str, book_url: &str) -> bool {
        self.book_dir(user_ns, book_url)
            .map(|dir| dir.join("book.txt").is_file())
            .unwrap_or(false)
    }

    pub async fn delete_book_files(&self, user_ns: &str, book_url: &str) -> Result<bool, AppError> {
        self.invalidate_index(user_ns, book_url).await;
        let book_dir = self.book_dir(user_ns, book_url)?;
        match fs::remove_dir_all(book_dir).await {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(err) => Err(AppError::Internal(err.into())),
        }
    }

    fn local_root(&self, user_ns: &str) -> PathBuf {
        self.storage_dir
            .join("data")
            .join(user_ns)
            .join(LOCAL_BOOK_DIR)
    }

    fn book_dir(&self, user_ns: &str, book_url: &str) -> Result<PathBuf, AppError> {
        let hash = local_txt_hash_from_url(book_url)?;
        Ok(self.local_root(user_ns).join(hash))
    }

    async fn read_index(
        &self,
        user_ns: &str,
        book_url: &str,
    ) -> Result<Arc<StoredTxtIndex>, AppError> {
        let cache_key = format!("{user_ns}:{book_url}");
        if let Some(hit) = self.indexes.lock().await.get(&cache_key) {
            return Ok(hit.clone());
        }
        let path = self.book_dir(user_ns, book_url)?.join("chapters.json");
        let data = fs::read_to_string(path)
            .await
            .map_err(map_local_txt_read_error)?;
        let mut index: StoredTxtIndex =
            serde_json::from_str(&data).map_err(|e| AppError::BadRequest(e.to_string()))?;
        // 旧版索引没有 isVolume（issue #33 之前导入的书）。这里按与分章时相同的
        // 判据就地补标：空区间 + 卷级标题。不回写文件 —— 索引是只读缓存，回写会
        // 引入并发写入与版本兼容问题，而每次读取重算的成本可以忽略。
        for chapter in index.chapters.iter_mut() {
            if !chapter.is_volume && chapter.start >= chapter.end {
                chapter.is_volume = is_volume_title(&chapter.title);
            }
        }
        let index = Arc::new(index);
        let mut cache = self.indexes.lock().await;
        if cache.len() >= LOCAL_TXT_INDEX_CACHE_LIMIT {
            if let Some(evicted) = cache.keys().next().cloned() {
                cache.remove(&evicted);
            }
        }
        cache.insert(cache_key, index.clone());
        Ok(index)
    }

    /// 丢弃某本书的目录缓存：重新导入会改写 `chapters.json`，删书会连目录一起删。
    async fn invalidate_index(&self, user_ns: &str, book_url: &str) {
        self.indexes
            .lock()
            .await
            .remove(&format!("{user_ns}:{book_url}"));
    }

    /// 释放闲置的 TXT 目录索引内存缓存（下次翻章按需重读）。
    pub async fn trim_caches(&self) {
        let mut indexes = self.indexes.lock().await;
        indexes.clear();
        indexes.shrink_to_fit();
    }
}

fn fallback_range(book_url: &str, text: &str) -> Vec<TxtChapterRange> {
    vec![TxtChapterRange {
        title: "正文".to_string(),
        url: build_chapter_url(book_url, 0),
        index: 0,
        start: 0,
        end: text.len(),
        is_volume: false,
    }]
}

const CUSTOM_TOC_RULE_BACKTRACK_LIMIT: usize = 100_000;

fn normalize_toc_line_endings(text: &str) -> Cow<'_, str> {
    let bytes = text.as_bytes();
    let has_bare_cr = bytes
        .iter()
        .enumerate()
        .any(|(index, byte)| *byte == b'\r' && bytes.get(index + 1) != Some(&b'\n'));
    if !has_bare_cr {
        return Cow::Borrowed(text);
    }

    let mut normalized = bytes.to_vec();
    for index in 0..normalized.len() {
        if normalized[index] == b'\r' && normalized.get(index + 1) != Some(&b'\n') {
            normalized[index] = b'\n';
        }
    }
    Cow::Owned(
        String::from_utf8(normalized)
            .expect("replacing ASCII carriage returns keeps TXT matching text valid UTF-8"),
    )
}

/// 手机端规则常使用 look-around，Rust `regex` 不支持这些断言。
/// 先走无回溯的快速引擎，无法编译时再用带回溯上限的兼容引擎。
enum TocRuleRegex {
    Fast(Regex),
    Compatible(fancy_regex::Regex),
}

impl TocRuleRegex {
    fn new(pattern: &str) -> Option<Self> {
        if let Ok(regex) = regex::RegexBuilder::new(pattern)
            .multi_line(true)
            .build()
        {
            return Some(Self::Fast(regex));
        }
        fancy_regex::RegexBuilder::new(pattern)
            .multi_line(true)
            .backtrack_limit(CUSTOM_TOC_RULE_BACKTRACK_LIMIT)
            .build()
            .ok()
            .map(Self::Compatible)
    }

    fn find_ranges(&self, text: &str) -> Option<Vec<(usize, usize)>> {
        let normalized_text = normalize_toc_line_endings(text);
        let text = normalized_text.as_ref();
        match self {
            Self::Fast(regex) => Some(
                regex
                    .find_iter(text)
                    .map(|item| (item.start(), item.end()))
                    .collect(),
            ),
            Self::Compatible(regex) => {
                let mut ranges = Vec::new();

                // 手机端规则常用 `(?<=[　\s])` 判断标题边界。文件首行前面没有字符，
                // 单独用虚拟换行匹配首行，再把偏移映射回原文。
                let first_line_end = text.find(['\r', '\n']).unwrap_or(text.len());
                if first_line_end > 0 {
                    let mut first_line = String::with_capacity(first_line_end + 1);
                    first_line.push('\n');
                    first_line.push_str(&text[..first_line_end]);
                    for item in regex.find_iter(&first_line) {
                        let item = item.ok()?;
                        if item.start() > 0 {
                            ranges.push((item.start() - 1, item.end() - 1));
                        }
                    }
                }

                for item in regex.find_iter(text) {
                    let item = item.ok()?;
                    ranges.push((item.start(), item.end()));
                }
                ranges.sort_unstable();
                let mut merged: Vec<(usize, usize)> = Vec::with_capacity(ranges.len());
                for range in ranges {
                    if range.0 >= range.1 {
                        continue;
                    }
                    if let Some(previous) = merged.last_mut() {
                        if range.0 < previous.1 {
                            previous.1 = previous.1.max(range.1);
                            continue;
                        }
                    }
                    merged.push(range);
                }
                Some(merged)
            }
        }
    }
}

fn parse_with_custom_toc_rule(
    book_url: &str,
    text: &str,
    rule: &TxtTocRule,
) -> Option<Vec<TxtChapterRange>> {
    let regex = match TocRuleRegex::new(rule.rule.trim()) {
        Some(regex) => regex,
        None => {
            tracing::warn!(rule = %rule.name, "TXT 目录规则无法编译");
            return None;
        }
    };
    let mut matches = match regex.find_ranges(text) {
        Some(ranges) => ranges.into_iter(),
        None => {
            tracing::warn!(rule = %rule.name, "TXT 目录规则执行失败，可能超过回溯上限");
            return None;
        }
    };
    let first = matches.next()?;
    if !is_standalone_match(text, first.0, first.1) {
        return None;
    }
    let mut chapters = Vec::new();

    if text[..first.0].trim().len() > 0 {
        chapters.push(TxtChapterRange {
            title: "序章".to_string(),
            url: build_chapter_url(book_url, 0),
            index: 0,
            start: 0,
            end: trim_chapter_end(text, first.0),
            is_volume: false,
        });
    }

    let mut current = first;
    loop {
        let next = matches.next();
        if next.is_some_and(|item| !is_standalone_match(text, item.0, item.1)) {
            return None;
        }
        let content_start = skip_line_break(text, current.1);
        let end = next
            .map(|item| trim_chapter_end(text, item.0).max(content_start))
            .unwrap_or(text.len());
        let title = text[current.0..current.1].trim().to_string();
        if title.is_empty() {
            return None;
        }
        let index = chapters.len() as i32;
        chapters.push(TxtChapterRange {
            title,
            url: build_chapter_url(book_url, index as usize),
            index,
            start: content_start,
            end,
            is_volume: false,
        });
        let Some(next) = next else {
            break;
        };
        current = next;
    }

    (!chapters.is_empty()).then_some(chapters)
}

fn is_standalone_match(text: &str, start: usize, end: usize) -> bool {
    let line_start = text[..start]
        .rfind(['\r', '\n'])
        .map(|index| index + 1)
        .unwrap_or(0);
    let line_end = text[end..]
        .find(['\r', '\n'])
        .map(|index| end + index)
        .unwrap_or(text.len());
    text[line_start..start].trim().is_empty() && text[end..line_end].trim().is_empty()
}

fn chapter_heading_regex() -> Option<Regex> {
    Regex::new(r"^(?:第[\p{N}零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+[章节回卷部集篇]|卷[\p{N}零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+)(?:$|[\s:：、.．\-—].*|[^\s:：、.．\-—](?:.*[^。！？!?；;，,、])?)$").ok()
}

/// 整行被成对括号包住的标题，如 `【第一卷】`、`（第二章 初见）`、`「楔子」`。
///
/// 这类写法在中医/出版排版里很常见，裸正则因为开头是 `【` 匹配不上，整行会被
/// 当成正文吞进上一章。legado 有对应规则（`特殊符号 标题(成对)`，默认关闭）；
/// 这里只在**去掉括号后整行仍是一个标题**时才认，因此不会把 `【此处删除】`
/// 这种夹在正文里的提示语误判成分章。
fn is_bracketed_heading(line: &str, heading_re: &Regex) -> bool {
    const PAIRS: &[(char, char)] = &[
        ('【', '】'),
        ('〔', '〕'),
        ('〖', '〗'),
        ('「', '」'),
        ('『', '』'),
        ('《', '》'),
        ('〈', '〉'),
        ('（', '）'),
        ('(', ')'),
        ('[', ']'),
        ('［', '］'),
    ];
    let mut chars = line.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let Some(last) = line.chars().next_back() else {
        return false;
    };
    if !PAIRS.iter().any(|(open, close)| *open == first && *close == last) {
        return false;
    }
    // `【】` 里除了标题不该再有换行/多余空白，直接取内层再走一遍标题判定。
    let inner = line[first.len_utf8()..line.len() - last.len_utf8()].trim();
    !inner.is_empty() && is_chapter_heading(inner, heading_re)
}

/// 标题本身是不是"卷/部/篇/集"这一层，而不是具体的"章/回/节"。
///
/// 用来决定空正文的章节是**卷标题页**还是**真正的解析异常**：只有卷级标题
/// 后面紧跟下一章（正文天然为空）才属于正常排版。
fn is_volume_title(line: &str) -> bool {
    // 先剥掉成对括号，`【第一卷】` 与 `第一卷` 判定一致。
    let trimmed = line.trim();
    let inner = trimmed
        .strip_prefix(['【', '〔', '〖', '「', '『', '《', '〈', '（', '(', '[', '［'])
        .and_then(|rest| {
            rest.strip_suffix(['】', '〕', '〗', '」', '』', '》', '〉', '）', ')', ']', '］'])
        })
        .unwrap_or(trimmed);
    let rest = inner.trim();
    // 卷名可能带副标题（`第一卷 风起云涌`），只看开头那一段。
    let head: String = rest
        .chars()
        .take_while(|ch| !ch.is_whitespace() && !matches!(ch, ':' | '：' | '、' | '.' | '．'))
        .collect();
    let is_digit = |ch: char| {
        ch.is_ascii_digit()
            || "零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟".contains(ch)
    };
    // 两种卷级写法都要认：
    //   `第一卷` / `第二部` —— 序号在单位前面（末位是单位字）
    //   `卷五`              —— 单位在序号前面（首位是单位字）
    let chars: Vec<char> = head.chars().collect();
    let ends_with_unit = chars
        .last()
        .is_some_and(|ch| matches!(ch, '卷' | '部' | '篇' | '集'));
    let starts_with_unit = chars.first() == Some(&'卷');
    if !ends_with_unit && !starts_with_unit {
        return false;
    }
    // 必须有数字部分，否则「卷」单独一个字不认。
    chars.iter().any(|ch| is_digit(*ch))
}

fn is_chapter_heading(line: &str, re: &Regex) -> bool {
    if line.is_empty() || line.chars().count() > 80 {
        return false;
    }
    re.is_match(line)
}

fn skip_line_break(text: &str, offset: usize) -> usize {
    let rest = &text[offset..];
    if rest.starts_with("\r\n") {
        offset + 2
    } else if rest.starts_with('\n') || rest.starts_with('\r') {
        offset + 1
    } else {
        offset
    }
}

fn trim_chapter_end(text: &str, mut end: usize) -> usize {
    while end > 0 {
        let prev = text[..end].chars().next_back();
        match prev {
            Some('\n') | Some('\r') => end -= prev.unwrap().len_utf8(),
            _ => break,
        }
    }
    end
}

fn parse_chapter_url(chapter_url: &str) -> Result<(String, i32), AppError> {
    let (book_url, raw_index) = chapter_url
        .rsplit_once('#')
        .ok_or_else(|| AppError::BadRequest("章节地址无效".to_string()))?;
    if !is_local_txt_url(book_url) {
        return Err(AppError::BadRequest("章节地址无效".to_string()));
    }
    let index = raw_index
        .parse::<i32>()
        .map_err(|_| AppError::BadRequest("章节序号无效".to_string()))?;
    Ok((book_url.to_string(), index))
}

fn local_txt_hash_from_url(book_url: &str) -> Result<&str, AppError> {
    let hash = book_url
        .strip_prefix("local-txt:")
        .filter(|value| {
            value.len() == LOCAL_TXT_HASH_LEN && value.chars().all(|ch| ch.is_ascii_hexdigit())
        })
        .ok_or_else(|| AppError::BadRequest("本地 TXT 地址无效".to_string()))?;
    Ok(hash)
}

fn map_local_txt_read_error(err: std::io::Error) -> AppError {
    if err.kind() == std::io::ErrorKind::NotFound {
        AppError::BadRequest("本地 TXT 不存在".to_string())
    } else {
        AppError::Internal(err.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::service::local_txt_default_rules::default_txt_toc_rules;

    #[test]
    fn default_txt_toc_rules_compile_in_compatible_engine() {
        for rule in default_txt_toc_rules() {
            if rule.rule.trim().is_empty() {
                continue;
            }
            assert!(
                TocRuleRegex::new(rule.rule.trim()).is_some(),
                "内置目录规则无法编译: {} => {}",
                rule.name,
                rule.rule
            );
        }
    }
}
