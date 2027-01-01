//! 目录分页规则 `nextTocUrl` 是 JS 且返回数组时（喜马拉雅类有声书源常见写法），
//! 必须把 `["url2","url3"]` 展开成多条分页地址，否则整本目录只有第一页。
use reader_rust::model::book_source::book_source_from_value;
use reader_rust::parser::rule_engine::RuleEngine;
use serde_json::json;

fn source_with_next_toc(next_toc_rule: &str) -> reader_rust::model::book_source::BookSource {
    book_source_from_value(json!({
        "bookSourceName": "分页探测",
        "bookSourceUrl": "http://mobile.ximalaya.com",
        "ruleToc": {
            "chapterList": "$.tracks.list",
            "chapterName": "title",
            "chapterUrl": "url",
            "nextTocUrl": next_toc_rule
        }
    }))
    .unwrap()
}

#[test]
fn js_next_toc_rule_returning_array_yields_each_page_url() {
    let source = source_with_next_toc(
        "@js:\nvar b = String(baseUrl).split('1/200')[0];\nvar list = [];\nfor (var i = 2; i < 4; ++i) { list.push(String(b + i + '/200')); }\nlist",
    );
    let body = json!({"tracks": {"list": [{"title": "第1集", "url": "u1"}], "maxPageId": 2}}).to_string();
    let base = "http://mobile.ximalaya.com/mobile/others/ca/album/track/124994802/true/1/200";
    let (chapters, next_urls) =
        RuleEngine::new().unwrap().chapter_list_page(&source, &body, base, Some(base));
    assert_eq!(chapters.len(), 1);
    assert_eq!(
        next_urls,
        vec![
            "http://mobile.ximalaya.com/mobile/others/ca/album/track/124994802/true/2/200".to_string(),
            "http://mobile.ximalaya.com/mobile/others/ca/album/track/124994802/true/3/200".to_string(),
        ]
    );
}

#[test]
fn js_next_toc_rule_returning_newline_list_still_works() {
    let source = source_with_next_toc("@js:\nbaseUrl + '/p2' + '\\n' + baseUrl + '/p3'");
    let body = json!({"tracks": {"list": [{"title": "第1集", "url": "u1"}]}}).to_string();
    let base = "https://toc.example.test/album/1";
    let (_, next_urls) =
        RuleEngine::new().unwrap().chapter_list_page(&source, &body, base, Some(base));
    assert_eq!(
        next_urls,
        vec![
            "https://toc.example.test/album/1/p2".to_string(),
            "https://toc.example.test/album/1/p3".to_string(),
        ]
    );
}
