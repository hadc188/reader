//! 发现页 JSON 分类键与目录 JS 字段规则的回归测试。

use reader_rust::{
    crawler::http_client::HttpClient,
    model::book_source::book_source_from_value,
    parser::rule_engine::RuleEngine,
    service::book_service::BookService,
    storage::cache::file_cache::FileCache,
};
use serde_json::json;

fn test_service() -> BookService {
    let root = std::env::temp_dir().join(format!("explore-name-{}", uuid::Uuid::new_v4()));
    BookService::new(
        HttpClient::new(5, None).expect("http client"),
        RuleEngine::new().expect("rule engine"),
        FileCache::new(root.join("cache")),
        root.to_string_lossy().as_ref(),
    )
}

#[test]
fn explore_json_accepts_name_instead_of_title() {
    let source = book_source_from_value(json!({
        "bookSourceName": "分类键",
        "bookSourceUrl": "https://example.test",
        "exploreUrl": r#"[
            {"name":"分类一","url":"https://example.test/a/"},
            {"name":"分类二","url":"https://example.test/b/"}
        ]"#
    }))
    .unwrap();

    let kinds = test_service().explore_kinds(&source).expect("explore kinds");
    let titles: Vec<&str> = kinds.iter().map(|kind| kind.title.as_str()).collect();
    assert_eq!(titles, ["分类一", "分类二"]);
}

#[test]
fn chapter_name_js_text_returns_plain_title() {
    let source = book_source_from_value(json!({
        "bookSourceName": "目录标题",
        "bookSourceUrl": "https://example.test",
        "ruleToc": {
            "chapterList": "div.list li a",
            "chapterName": "<js>String(result.text())</js>",
            "chapterUrl": "@href"
        }
    }))
    .unwrap();
    let body = r#"<div class="list">
        <li><a href="/book/1/1.html" title="第一章">第一章</a></li>
        <li><a href="/book/1/2.html" title="第二章">第二章</a></li>
    </div>"#;

    let (chapters, _) = RuleEngine::new()
        .unwrap()
        .chapter_list(&source, body, "https://example.test/book/1/", None);

    let titles: Vec<&str> = chapters.iter().map(|chapter| chapter.title.as_str()).collect();
    assert_eq!(titles, ["第一章", "第二章"]);
    assert!(chapters[0].url.ends_with("/book/1/1.html"));
}
