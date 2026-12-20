//! 目录 formatJs 与 legado 风格去重（保留最后一次出现）的回归测试。
use reader_rust::{model::book_source::book_source_from_value, parser::rule_engine::RuleEngine};
use serde_json::json;

fn toc_source(toc: serde_json::Value) -> reader_rust::model::book_source::BookSource {
    book_source_from_value(json!({
        "bookSourceName": "测试书源",
        "bookSourceUrl": "https://example.test",
        "ruleToc": toc,
    }))
    .unwrap()
}

fn detail_page() -> String {
    // 顶部倒序最新章区块 + 完整目录（末尾重复）。
    let mut html = String::from(r#"<div class="latest">"#);
    for n in (1..=3).rev() {
        html.push_str(&format!(
            r#"<li><a href="/reader/1/{n}.html">第{n}章 最新</a></li>"#
        ));
    }
    html.push_str(r#"</div><a name="chapters"></a><ul>"#);
    for n in 1..=3 {
        html.push_str(&format!(
            r#"<li><a href="/reader/1/{n}.html">第{n}章 正文</a></li>"#
        ));
    }
    html.push_str("</ul>");
    html
}

const FORMAT_JS: &str = r#"var out = [], seen = {};
for (var i = chapters.length - 1; i >= 0; i--) {
  var c = chapters[i], u = c && c.url;
  if (u && !seen[u]) { seen[u] = 1; out.unshift(c); }
}
chapters = out;"#;

#[test]
fn batch_format_js_and_keep_last_dedup_match_legado_order() {
    let engine = RuleEngine::new().unwrap();
    let source = toc_source(json!({
        "chapterList": "a[name=\"chapters\"] + ul > li > a[href^=\"/reader/\"]",
        "chapterName": "a@text@js:result.replace(/\\s*最新$/, '')",
        "chapterUrl": "a@href",
        "formatJs": FORMAT_JS,
    }));
    let (chapters, _) =
        engine.chapter_list(&source, &detail_page(), "https://example.test/book/1/", None);
    assert_eq!(chapters.len(), 3, "重复链接应只保留一条");
    let titles: Vec<_> = chapters.iter().map(|c| c.title.as_str()).collect();
    assert_eq!(
        titles,
        vec!["第1章 正文", "第2章 正文", "第3章 正文"],
        "应保留完整目录里的最后一次出现"
    );
    assert_eq!(
        chapters.iter().map(|c| c.index).collect::<Vec<_>>(),
        vec![0, 1, 2]
    );
}

#[test]
fn keep_last_dedup_without_format_js_matches_legado_order() {
    let engine = RuleEngine::new().unwrap();
    let source = toc_source(json!({
        "chapterList": "a[name=\"chapters\"] + ul > li > a[href^=\"/reader/\"]",
        "chapterName": "a@text",
        "chapterUrl": "a@href",
    }));
    let (chapters, _) =
        engine.chapter_list(&source, &detail_page(), "https://example.test/book/1/", None);
    assert_eq!(chapters.len(), 3);
    assert_eq!(chapters[0].title, "第1章 正文");
    assert_eq!(chapters[2].title, "第3章 正文");
}

#[test]
fn per_chapter_format_js_keeps_working() {
    let engine = RuleEngine::new().unwrap();
    let source = toc_source(json!({
        "chapterList": "a[name=\"chapters\"] + ul > li > a[href^=\"/reader/\"]",
        "chapterName": "a@text",
        "chapterUrl": "a@href",
        "formatJs": "`${index}.${title}`",
    }));
    let (chapters, _) =
        engine.chapter_list(&source, &detail_page(), "https://example.test/book/1/", None);
    assert_eq!(chapters.len(), 3);
    assert_eq!(chapters[0].title, "1.第1章 正文");
    assert_eq!(chapters[2].title, "3.第3章 正文");
}