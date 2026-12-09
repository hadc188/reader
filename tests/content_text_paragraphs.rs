//! 正文 `@text` 段落保留的回归测试。

use reader_rust::{model::book_source::book_source_from_value, parser::rule_engine::RuleEngine};
use serde_json::json;

fn source_with_content_rule(content: &str) -> reader_rust::model::book_source::BookSource {
    book_source_from_value(json!({
        "bookSourceName": "正文分段",
        "bookSourceUrl": "https://example.test",
        "ruleContent": { "content": content }
    }))
    .unwrap()
}

#[test]
fn content_text_rule_keeps_paragraph_breaks() {
    let source = source_with_content_rule("#content@text");
    let body = r#"<div id="content">
        <script>ad()</script>
        <div><p>　　第一段。</p><p></p><p>　　第二段。</p></div>
    </div>"#;

    let text = RuleEngine::new()
        .unwrap()
        .content(&source, body, "https://example.test/book/1/", None);

    assert_eq!(text, "第一段。\n第二段。");
}

#[test]
fn content_html_rule_still_returns_markup() {
    let source = source_with_content_rule("#content@html");
    let body = r#"<div id="content"><p>第一段。</p><p>第二段。</p></div>"#;

    let text = RuleEngine::new()
        .unwrap()
        .content(&source, body, "https://example.test/book/1/", None);

    assert!(text.contains("<p>"), "got {text:?}");
}
