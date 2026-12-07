use reader_rust::model::book_source::book_source_from_value;
use reader_rust::parser::rule_engine::RuleEngine;
use serde_json::json;

fn toc_source() -> reader_rust::model::book_source::BookSource {
    book_source_from_value(json!({
        "bookSourceName": "XPath 目录",
        "bookSourceUrl": "https://xpath-toc.test",
        "ruleToc": {
            "chapterList": "//div[@id='chapterlist']/p[a[contains(@href,'.html') and not(contains(@href,'index'))]]",
            "chapterName": "tag.a@text",
            "chapterUrl": "tag.a@href"
        }
    }))
    .unwrap()
}

fn toc_page(rows: &str) -> String {
    format!(
        r#"<!DOCTYPE html>
<html><head><meta http-equiv="Content-Type" content="application/xhtml+xml;charset=utf-8"/></head>
<body>
<div id="chapterlist" class="directoryArea">
{rows}
<p class="page">
  <a href="/0_199/index_1.html">首页</a>
  <a href="/0_199/index_2.html">下一页</a>
  <a href="/0_199/index_14.html">尾页</a>
</p>
</div>
</body></html>"#
    )
}

fn toc_page_with_paging(rows: &str, current_index: u32, tail_index: u32) -> String {
    let next_index = current_index + 1;
    format!(
        r#"<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body>
<div id="chapterlist" class="directoryArea">
{rows}
<p class="page">
  <a href="/book/index_{next_index}.html">下一页</a>
  <a href="/book/index_{tail_index}.html">尾页</a>
</p>
</div>
</body></html>"#
    )
}

#[test]
fn xpath_toc_selects_every_chapter_link() {
    let rows = r##"
<p><a href="#bottom" style="color:Red;">↓直达页面底部</a></p>
<p><a href='/0_199/5795660.html'>第一章 秦羽</a></p>
<p><a href='/0_199/5795663.html'>第二章 决心</a></p>
<p><a href='/0_199/5795666.html'>第三章 夜谈</a></p>"##;
    let (chapters, _) = RuleEngine::new().unwrap().chapter_list(
        &toc_source(),
        &toc_page(rows),
        "https://m.shubiquge.com/0_199/index.html",
        None,
    );

    assert_eq!(chapters.len(), 3, "目录应解析出全部章节，而不是只有一条");
    assert_eq!(chapters[0].title, "第一章 秦羽");
    assert_eq!(
        chapters[0].url,
        "https://m.shubiquge.com/0_199/5795660.html"
    );
    assert_eq!(chapters[2].title, "第三章 夜谈");
}

#[test]
fn xpath_toc_reuses_jsoup_field_rules_for_each_selected_p() {
    let rows = r#"
<p><a href="/1.html">第一章</a></p>
<p><a href="/2.html">第二章</a></p>"#;
    let source = book_source_from_value(json!({
        "bookSourceName": "XPath 目录字段",
        "bookSourceUrl": "https://xpath-toc.test",
        "ruleToc": {
            "chapterList": "//div[@id='chapterlist']/p[a[contains(@href,'.html') and not(contains(@href,'index'))]]",
            "chapterName": "tag.a@text",
            "chapterUrl": "tag.a@href"
        }
    }))
    .unwrap();
    let (chapters, _) = RuleEngine::new().unwrap().chapter_list(
        &source,
        &toc_page(rows),
        "https://xpath-toc.test/book/index.html",
        None,
    );
    assert_eq!(
        chapters
            .iter()
            .map(|chapter| chapter.title.as_str())
            .collect::<Vec<_>>(),
        ["第一章", "第二章"]
    );
}

#[test]
fn xpath_toc_next_script_uses_the_current_page_url() {
    let source = book_source_from_value(json!({
        "bookSourceName": "XPath 目录分页",
        "bookSourceUrl": "https://xpath-toc.test",
        "ruleToc": {
            "chapterList": "//div[@id='chapterlist']/p[a[contains(@href,'.html') and not(contains(@href,'index'))]]",
            "chapterName": "tag.a@text",
            "chapterUrl": "tag.a@href",
            "nextTocUrl": "<js>\nvar h = String(result || \"\");\nvar b = String(baseUrl || \"\");\nvar m = b.match(/index_?(\\d*)\\.html/);\nvar curNo = (m && m[1]) ? parseInt(m[1], 10) : 1;\nvar t = h.match(/href=\"([^\"]*index_(\\d+)\\.html)\"[^>]*>\\s*尾页/);\nvar nxt = \"\";\nif (t) {\n  var total = parseInt(t[2], 10);\n  if (total && curNo < total) {\n    nxt = b.replace(/index_?\\d*\\.html/, \"index_\" + (curNo + 1) + \".html\");\n  }\n}\nnxt;\n</js>"
        }
    }))
    .unwrap();
    let rows = r#"
<p><a href="/1.html">第一章</a></p>
<p><a href="/2.html">第二章</a></p>"#;
    let (_, next) = RuleEngine::new().unwrap().chapter_list(
        &source,
        &toc_page_with_paging(rows, 3, 14),
        "https://xpath-toc.test/book/index_3.html",
        None,
    );
    assert_eq!(
        next,
        vec!["https://xpath-toc.test/book/index_4.html".to_string()]
    );
}

#[test]
fn xpath_toc_next_rule_can_use_xpath() {
    let source = book_source_from_value(json!({
        "bookSourceName": "XPath 目录分页",
        "bookSourceUrl": "https://xpath-toc.test",
        "ruleToc": {
            "chapterList": "//div[@id='chapterlist']/p[a[contains(@href,'.html') and not(contains(@href,'index'))]]",
            "chapterName": "tag.a@text",
            "chapterUrl": "tag.a@href",
            "nextTocUrl": "//p[@class='page']/a[contains(text(),'下一页')]/@href"
        }
    }))
    .unwrap();
    let rows = r#"
<p><a href="/1.html">第一章</a></p>"#;
    let (_, next) = RuleEngine::new().unwrap().chapter_list(
        &source,
        &toc_page_with_paging(rows, 3, 14),
        "https://xpath-toc.test/book/index_3.html",
        None,
    );
    assert_eq!(
        next,
        vec!["https://xpath-toc.test/book/index_4.html".to_string()]
    );
}
