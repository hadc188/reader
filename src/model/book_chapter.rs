use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BookChapter {
    pub title: String,
    pub url: String,
    pub index: i32,
    pub tag: Option<String>,
    pub is_vip: bool,
    pub is_pay: bool,
    pub is_volume: bool,
    /// 目录层级，顶层为 0。
    pub toc_level: i32,
    /// 连续翻页可读、但不在逻辑目录中展示的物理页。
    pub hidden_from_toc: bool,
    /// 与首个子章节共享 XHTML 的纯结构卷节点。
    pub is_structural_volume: bool,
}
