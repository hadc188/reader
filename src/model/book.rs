use serde::{Deserialize, Serialize};

use super::search::SearchBook;

pub const BOOK_TYPE_VIDEO: i32 = 1 << 2;
pub const BOOK_TYPE_TEXT: i32 = 1 << 3;
pub const BOOK_TYPE_AUDIO: i32 = 1 << 5;
pub const BOOK_TYPE_IMAGE: i32 = 1 << 6;
pub const BOOK_TYPE_WEB_FILE: i32 = 1 << 7;

pub const MEDIA_TYPE_MASK: i32 =
    BOOK_TYPE_VIDEO | BOOK_TYPE_TEXT | BOOK_TYPE_AUDIO | BOOK_TYPE_IMAGE | BOOK_TYPE_WEB_FILE;

/// 替换书籍类型中的媒体位，保留其他标志位。
pub fn apply_book_source_type(book: &mut Book, book_source_type: Option<i32>) {
    let media_type = match book_source_type.unwrap_or(0) {
        1 => BOOK_TYPE_AUDIO,
        2 => BOOK_TYPE_IMAGE,
        3 => BOOK_TYPE_WEB_FILE,
        4 => BOOK_TYPE_VIDEO,
        _ => BOOK_TYPE_TEXT,
    };
    book.r#type = Some((book.r#type.unwrap_or(0) & !MEDIA_TYPE_MASK) | media_type);
}

/// 保存书籍时的媒体类型处理：书源未声明类型（`bookSourceType` 为 0/缺省）时，
/// 不覆盖书籍已明确标出的非文本媒体类型。
///
/// 有声/漫画书源的目录脚本常用 `book.type = 32`（或 `book.type = 1`）来声明类型，
/// 而书源自身的 `bookSourceType` 仍是默认 0。若保存时一律按 0 覆盖成 TEXT，
/// 检测到的有声类型会被下一次保存抹掉，阅读入口又退回文本模式。
///
/// `existing` 是保存前书架里同一本书的记录（新书传 `None`）。
pub fn apply_book_source_type_preserving_detected(
    book: &mut Book,
    book_source_type: Option<i32>,
    existing: Option<&Book>,
) {
    if book_source_type.unwrap_or(0) != 0 {
        apply_book_source_type(book, book_source_type);
        return;
    }
    let incoming = book.r#type.unwrap_or(0) & MEDIA_TYPE_MASK;
    let existing_media = existing
        .map(|item| item.r#type.unwrap_or(0) & MEDIA_TYPE_MASK)
        .unwrap_or(0);
    let media_type = if incoming != 0 && incoming != BOOK_TYPE_TEXT {
        incoming
    } else if existing_media != 0 && existing_media != BOOK_TYPE_TEXT {
        existing_media
    } else {
        BOOK_TYPE_TEXT
    };
    book.r#type = Some((book.r#type.unwrap_or(0) & !MEDIA_TYPE_MASK) | media_type);
}

/// 把书源脚本写入的 `book.type` 归一成媒体位。
///
/// 新式书源用 Legado `BookType` 位域（video=4 / text=8 / audio=32 / image=64 /
/// webFile=128）；旧式数据与脚本仍可能写 1 音频 / 2 图片 / 3 文件 这组小数字
/// （对应 JS 侧 `book.upType()` 的映射）。
pub fn normalize_detected_media_type(raw: i32) -> i32 {
    if raw <= 0 {
        return BOOK_TYPE_TEXT;
    }
    let bits = raw & MEDIA_TYPE_MASK;
    if bits != 0 {
        return bits;
    }
    match raw {
        1 => BOOK_TYPE_AUDIO,
        2 => BOOK_TYPE_IMAGE,
        3 => BOOK_TYPE_WEB_FILE,
        _ => BOOK_TYPE_TEXT,
    }
}

pub fn is_image_book(book: &Book) -> bool {
    book.r#type.unwrap_or(0) & BOOK_TYPE_IMAGE != 0
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct BookReadConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_replace_rule: Option<bool>,
    /// Preserve the remaining Legado reading settings during book round trips.
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Book {
    pub name: String,
    pub author: String,
    pub book_url: String,
    pub origin: String,
    pub origin_name: Option<String>,
    pub cover_url: Option<String>,
    pub toc_url: Option<String>,
    pub charset: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_config: Option<BookReadConfig>,
    pub custom_cover_url: Option<String>,
    /// 用户自定义书名/作者/简介之前的原始值, 用于「还原」。
    ///
    /// 只在**首次**保存自定义内容时写入, 之后不再变动 —— 这样无论用户改过多少轮,
    /// 都能一键回到最初始(书源/导入时)的样子。三个字段都是 Option: 从未自定义过
    /// 的书它们是 None, 此时「还原」无内容可回退。
    pub original_name: Option<String>,
    pub original_author: Option<String>,
    pub original_intro: Option<String>,
    pub can_update: Option<bool>,
    pub dur_chapter_index: Option<i32>,
    pub dur_chapter_pos: Option<i32>,
    pub dur_chapter_time: Option<i64>,
    pub dur_chapter_title: Option<String>,
    pub intro: Option<String>,
    pub latest_chapter_title: Option<String>,
    pub last_check_time: Option<i64>,
    pub total_chapter_num: Option<i32>,
    pub r#type: Option<i32>,
    pub group: Option<i64>,
    /// Legado 的 `order`: 手动排序(书架排序方式=「手动排序」)时的位置。
    ///
    /// 之前顺序完全靠 bookshelf.json 的数组下标表达, 与 Legado 的备份格式
    /// 互不相认 —— 从 Legado 恢复的书架会把 order 一路丢弃, 「手动排序」
    /// 退化成导入顺序; 反过来导出给 Legado 也没有 order 可用。
    /// 缺失时前端把这本书排在所有有 order 的书之后, 老数据无需迁移。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<i32>,
    pub word_count: Option<String>,
    pub info_html: Option<String>,
    pub toc_html: Option<String>,
    pub kind: Option<String>,
    pub update_time: Option<String>,
    pub can_re_name: Option<String>,
    pub download_urls: Option<String>,
    /// Per-source search hits retained for stable source switching after the
    /// book is added to the shelf.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_candidates: Option<Vec<SearchBook>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_type_sets_legado_media_bits_without_losing_flags() {
        let mut book = Book {
            r#type: Some(BOOK_TYPE_TEXT | (1 << 8)),
            ..Book::default()
        };
        apply_book_source_type(&mut book, Some(2));
        assert_eq!(book.r#type, Some(BOOK_TYPE_IMAGE | (1 << 8)));
        assert!(is_image_book(&book));

        apply_book_source_type(&mut book, Some(0));
        assert_eq!(book.r#type, Some(BOOK_TYPE_TEXT | (1 << 8)));
        assert!(!is_image_book(&book));
    }

    #[test]
    fn detected_media_type_normalizes_legacy_and_bitfield_values() {
        assert_eq!(normalize_detected_media_type(32), BOOK_TYPE_AUDIO);
        assert_eq!(normalize_detected_media_type(1), BOOK_TYPE_AUDIO);
        assert_eq!(normalize_detected_media_type(2), BOOK_TYPE_IMAGE);
        assert_eq!(normalize_detected_media_type(3), BOOK_TYPE_WEB_FILE);
        assert_eq!(normalize_detected_media_type(8), BOOK_TYPE_TEXT);
        assert_eq!(normalize_detected_media_type(0), BOOK_TYPE_TEXT);
        assert_eq!(normalize_detected_media_type(-3), BOOK_TYPE_TEXT);
        assert!(normalize_detected_media_type(32) & BOOK_TYPE_AUDIO != 0);
        assert!(normalize_detected_media_type(1) & BOOK_TYPE_AUDIO != 0);
        assert_eq!(normalize_detected_media_type(8) & BOOK_TYPE_AUDIO, 0);
    }

    #[test]
    fn saving_keeps_detected_audio_type_when_source_declares_no_type() {
        // 有声书源 bookSourceType=0，目录脚本写了 book.type = 32：保存时不能被 0 覆盖回 TEXT。
        let mut incoming = Book { r#type: Some(BOOK_TYPE_AUDIO | (1 << 8)), ..Book::default() };
        apply_book_source_type_preserving_detected(&mut incoming, Some(0), None);
        assert_eq!(incoming.r#type, Some(BOOK_TYPE_AUDIO | (1 << 8)));

        // 请求里没带类型（如详情合并后 type 丢失），但书架里已是音频：保留书架的音频位。
        let existing = Book { r#type: Some(BOOK_TYPE_AUDIO), ..Book::default() };
        let mut incoming = Book { r#type: None, ..Book::default() };
        apply_book_source_type_preserving_detected(&mut incoming, Some(0), Some(&existing));
        assert_eq!(incoming.r#type, Some(BOOK_TYPE_AUDIO));

        // 普通新书仍然按 0 落成文本。
        let mut plain = Book { r#type: None, ..Book::default() };
        apply_book_source_type_preserving_detected(&mut plain, Some(0), None);
        assert_eq!(plain.r#type, Some(BOOK_TYPE_TEXT));

        // 书源显式声明了类型时仍以书源为准（比如换到漫画源）。
        let mut declared = Book { r#type: Some(BOOK_TYPE_TEXT), ..Book::default() };
        apply_book_source_type_preserving_detected(&mut declared, Some(2), None);
        assert_eq!(declared.r#type, Some(BOOK_TYPE_IMAGE));
    }
}
