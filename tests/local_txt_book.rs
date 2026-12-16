use reader_rust::service::local_txt_book::{build_chapter_url, parse_txt_chapters, TxtTocRule};
use reader_rust::service::local_txt_default_rules::default_txt_toc_rules;

#[test]
fn txt_parser_splits_common_chapter_headings() {
    let text = "序言\n这里是序言。\n第1章 初见\n第一章正文。\n第二章 重逢\n第二章正文。\n";

    let chapters = parse_txt_chapters("local-txt:abc123", text);

    assert_eq!(chapters.len(), 3);
    assert_eq!(chapters[0].title, "序章");
    assert_eq!(chapters[0].url, "local-txt:abc123#0");
    assert_eq!(chapters[0].content.trim(), "序言\n这里是序言。");
    assert_eq!(chapters[1].title, "第1章 初见");
    assert_eq!(chapters[1].content.trim(), "第一章正文。");
    assert_eq!(chapters[2].title, "第二章 重逢");
    assert_eq!(chapters[2].content.trim(), "第二章正文。");
}

#[test]
fn txt_default_rules_match_legado_enabled_set() {
    let rules = default_txt_toc_rules();

    assert_eq!(rules.len(), 26);
    assert_eq!(rules.iter().filter(|rule| rule.enable).count(), 11);
    assert!(rules.iter().any(|rule| rule.name == "目录(去空白)" && rule.enable));
    assert!(rules.iter().any(|rule| rule.name == "数字 分隔符 标题名称" && !rule.enable));
    assert!(rules.iter().any(|rule| rule.name == "默认分章规则" && !rule.enable));
}

#[test]
fn txt_default_rules_do_not_split_numbered_list() {
    let text = "第一章 开始\n\n1. 起床\n2、洗漱\n3）出门\n 4. 整理\n01. 出发\n\n这里继续正文内容。\n第二章 结束\n这里仍然是第二章内容。\n";
    let chapters =
        reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
            "local-txt:default-rules-list",
            text,
            &default_txt_toc_rules(),
        );

    let titles = chapters
        .iter()
        .map(|chapter| chapter.title.as_str())
        .collect::<Vec<_>>();
    assert_eq!(titles, vec!["第一章 开始", "第二章 结束"]);
    assert!(text[chapters[0].start..chapters[0].end]
        .contains("1. 起床\n2、洗漱\n3）出门\n 4. 整理\n01. 出发"));
}

#[test]
fn txt_parser_splits_no_space_chapter_headings() {
    let text = "第一章初见\n第一章正文。\n第2章重逢\n第二章正文。\n";

    let chapters = parse_txt_chapters("local-txt:nospace", text);

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "第一章初见");
    assert_eq!(chapters[0].content.trim(), "第一章正文。");
    assert_eq!(chapters[1].title, "第2章重逢");
    assert_eq!(chapters[1].content.trim(), "第二章正文。");
}

#[test]
fn txt_custom_toc_rule_is_applied_to_import() {
    let text = "【甲】\n正文甲。\n【乙】\n正文乙。\n";
    let rule = TxtTocRule {
        id: 1,
        name: "方括号章节".to_string(),
        rule: r"(?m)^【[^】]+】$".to_string(),
        example: "【甲】".to_string(),
        enable: true,
        order: 1,
    };
    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:custom-rule",
        text,
        &[rule],
    );

    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].title, "【甲】");
    assert_eq!(parsed[1].title, "【乙】");
}

#[test]
fn txt_custom_rule_supports_legado_lookaround_and_multiline() {
    let text = "序章\n这里是序章内容。\n正文 开始\n这里是正文内容。\n正文完\n不应分章。\n第1章 初见\n这里是第一章内容。\n第1节课\n不应分章。\n第1篇章\n这里是篇章内容。\n第1篇张\n不应分章。\n第二章 结束\n结尾。\n";
    let rule = TxtTocRule {
        id: 1,
        name: "手机端目录规则".to_string(),
        rule: r"^[ 　\t]{0,4}(?:序章|楔子|正文(?!完|结)|终章|后记|尾声|番外|第\s{0,4}[\d〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+?\s{0,4}(?:章|节(?!课)|卷|集(?![合和])|部(?![分赛游])|篇(?!张))).{0,30}$".to_string(),
        example: "第一章 标准的粤语就是这样".to_string(),
        enable: true,
        order: 1,
    };

    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:legado-lookaround",
        text,
        &[rule],
    );

    let titles = parsed
        .iter()
        .map(|chapter| chapter.title.as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        titles,
        vec!["序章", "正文 开始", "第1章 初见", "第1篇章", "第二章 结束"]
    );
    assert!(text[parsed[2].start..parsed[2].end].contains("第1节课"));
    assert!(text[parsed[3].start..parsed[3].end].contains("第1篇张"));
}

#[test]
fn txt_custom_rule_matches_legado_lookbehind_on_first_line() {
    let text = "第1章 开始\n这里是第一章内容。\n第二章 后来\n这里是第二章内容。\n";
    let rule = TxtTocRule {
        id: 1,
        name: "手机端首行目录规则".to_string(),
        rule: r"(?<=[　\s])第\s{0,4}[\d〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+?\s{0,4}章.{0,30}$".to_string(),
        example: "第1章 开始".to_string(),
        enable: true,
        order: 1,
    };

    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:legado-lookbehind-first-line",
        text,
        &[rule],
    );

    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].title, "第1章 开始");
    assert_eq!(parsed[1].title, "第二章 后来");
    assert!(text[parsed[0].start..parsed[0].end].contains("这里是第一章内容。"));
}

#[test]
fn txt_custom_rule_merges_overlapping_first_line_matches() {
    let text = "  第1章 开始\n这里是第一章内容。\n第二章 后来\n这里是第二章内容。\n";
    let rule = TxtTocRule {
        id: 1,
        name: "首行空白目录规则".to_string(),
        rule: r"(?<=\s)\s*第\s{0,4}[\d〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+?\s{0,4}章.*$".to_string(),
        example: "  第1章 开始".to_string(),
        enable: true,
        order: 1,
    };

    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:legado-overlap-first-line",
        text,
        &[rule],
    );

    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].title, "第1章 开始");
    assert_eq!(parsed[1].title, "第二章 后来");
    assert!(text[parsed[0].start..parsed[0].end].contains("这里是第一章内容。"));
}

#[test]
fn txt_custom_rule_supports_cr_only_line_endings() {
    let text = "第1章 开始\r这里是第一章内容。\r第二章 后来\r这里是第二章内容。";
    let rule = TxtTocRule {
        id: 1,
        name: "CR 换行目录规则".to_string(),
        rule: r"(?<=[　\s])第\s{0,4}[\d〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+?\s{0,4}章.{0,30}$".to_string(),
        example: "第1章 开始".to_string(),
        enable: true,
        order: 1,
    };

    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:legado-cr-only",
        text,
        &[rule],
    );

    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].title, "第1章 开始");
    assert_eq!(parsed[1].title, "第二章 后来");
    assert!(text[parsed[0].start..parsed[0].end].contains("这里是第一章内容。"));
}

#[test]
fn txt_fallback_splits_cr_only_headings() {
    let text = "第1章 开始\r这里是第一章内容。\r第二章 后来\r这里是第二章内容。";

    let chapters = parse_txt_chapters("local-txt:cr-only-fallback", text);

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "第1章 开始");
    assert!(chapters[0].content.contains("这里是第一章内容。"));
    assert_eq!(chapters[1].title, "第二章 后来");
}

#[test]
fn txt_custom_toc_rules_fall_through_in_order() {
    let text = "【甲】\n正文甲。\n【乙】\n正文乙。\n";
    let rules = vec![
        TxtTocRule {
            id: 1,
            name: "不存在的标题".to_string(),
            rule: r"(?m)^第.+章$".to_string(),
            example: "第一章".to_string(),
            enable: true,
            order: 1,
        },
        TxtTocRule {
            id: 2,
            name: "方括号章节".to_string(),
            rule: r"(?m)^【[^】]+】$".to_string(),
            example: "【甲】".to_string(),
            enable: true,
            order: 2,
        },
    ];

    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:custom-fallthrough",
        text,
        &rules,
    );

    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].title, "【甲】");
    assert_eq!(parsed[1].title, "【乙】");
}

#[test]
fn txt_custom_toc_rules_fall_through_after_empty_title_match() {
    let text = "\n \n【甲】\n正文甲。\n【乙】\n正文乙。\n";
    let rules = vec![
        TxtTocRule {
            id: 1,
            name: "空行".to_string(),
            rule: r"(?m)^[ ]+$".to_string(),
            example: "空行".to_string(),
            enable: true,
            order: 1,
        },
        TxtTocRule {
            id: 2,
            name: "方括号章节".to_string(),
            rule: r"(?m)^【[^】]+】$".to_string(),
            example: "【甲】".to_string(),
            enable: true,
            order: 2,
        },
    ];

    let parsed = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:custom-empty-title",
        text,
        &rules,
    );

    assert_eq!(parsed[0].title, "【甲】");
    assert_eq!(parsed[1].title, "【乙】");
}

#[test]
fn txt_parser_ignores_numbered_prose_with_sentence_punctuation() {
    let text = "第一章 开始\n1. 他抵达车站。\n他继续向前。\n第二章 结束\n正文二。\n";

    let chapters = parse_txt_chapters("local-txt:numbered-prose", text);

    assert_eq!(chapters.len(), 2);
    assert!(chapters[0].content.contains("1. 他抵达车站。"));
}

#[test]
fn txt_parser_does_not_split_numbered_list_by_default() {
    let text = "第一章 开始\n\n1. 起床\n2. 洗漱\n3. 出门\n\n正文继续。\n第二章 结束\n正文二。\n";

    let chapters = parse_txt_chapters("local-txt:numbered-list", text);

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "第一章 开始");
    assert!(chapters[0].content.contains("1. 起床\n2. 洗漱\n3. 出门"));
    assert_eq!(chapters[1].title, "第二章 结束");
}

#[test]
fn txt_custom_rule_splits_numbered_chapter_headings() {
    let text = "01、初见\n第一章正文。\n02、重逢\n第二章正文。\n";
    let rules = vec![TxtTocRule {
        id: 1,
        name: "数字章节".to_string(),
        rule: r"(?m)^\d{1,5}、.+$".to_string(),
        example: "01、初见".to_string(),
        enable: true,
        order: 1,
    }];

    let chapters = reader_rust::service::local_txt_book::parse_txt_chapter_ranges_with_rules(
        "local-txt:numbered-rule",
        text,
        &rules,
    );

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "01、初见");
    assert_eq!(chapters[1].title, "02、重逢");
}

#[test]
fn txt_parser_falls_back_to_single_body_chapter() {
    let text = "没有章节标题\n只有正文\n";

    let chapters = parse_txt_chapters("local-txt:book", text);

    assert_eq!(chapters.len(), 1);
    assert_eq!(chapters[0].title, "正文");
    assert_eq!(chapters[0].url, "local-txt:book#0");
    assert_eq!(chapters[0].content, text);
}

#[test]
fn txt_parser_allows_empty_chapters_between_adjacent_headings() {
    let text = "第1章 空章\n第二章 正文\n第二章内容。\n";

    let chapters = parse_txt_chapters("local-txt:empty", text);

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "第1章 空章");
    assert_eq!(chapters[0].content, "");
    assert_eq!(chapters[1].title, "第二章 正文");
    assert_eq!(chapters[1].content.trim(), "第二章内容。");
}

#[test]
fn txt_chapter_urls_are_stable_by_book_url_and_index() {
    assert_eq!(
        build_chapter_url("local-txt:abc123", 7),
        "local-txt:abc123#7"
    );
}

#[tokio::test]
async fn txt_import_saves_book_index_and_content_for_server_bookshelf() {
    let storage_dir =
        std::env::temp_dir().join(format!("reader-rust-local-txt-test-{}", std::process::id()));
    if storage_dir.exists() {
        std::fs::remove_dir_all(&storage_dir).unwrap();
    }
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);
    let bytes = "第1章 开始\n这里是第一章内容。\n第二章 后来\n这里是第二章内容。".as_bytes();

    let book = service
        .import_txt_book("alice", "测试小说.txt", bytes)
        .await
        .unwrap();
    let chapters = service
        .get_chapter_list("alice", &book.book_url)
        .await
        .unwrap();
    let content = service
        .get_content("alice", &chapters[1].url)
        .await
        .unwrap();

    assert_eq!(book.name, "测试小说");
    assert_eq!(book.origin, "local-txt");
    assert_eq!(book.origin_name.as_deref(), Some("本地 TXT"));
    assert_eq!(book.can_update, Some(false));
    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "第1章 开始");
    assert_eq!(chapters[1].title, "第二章 后来");
    assert_eq!(content.trim(), "这里是第二章内容。");

    let _ = std::fs::remove_dir_all(storage_dir);
}

#[tokio::test]
async fn txt_existing_book_rebuilds_with_new_rules() {
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-rebuild-test-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&storage_dir);
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);
    let text = "第一卷\n\n01、初见\n这里是第一章正文。\n02、重逢\n这里是第二章正文。\n";
    let book = service
        .import_txt_book("alice", "重建目录.txt", text.as_bytes())
        .await
        .unwrap();
    let before = service
        .get_chapter_list("alice", &book.book_url)
        .await
        .unwrap();
    let rules = vec![TxtTocRule {
        id: 1,
        name: "数字章节".to_string(),
        rule: r"(?m)^\d{1,5}、.+$".to_string(),
        example: "01、初见".to_string(),
        enable: true,
        order: 1,
    }];

    let rebuilt = service
        .rebuild_chapters_with_rules("alice", &book.book_url, &rules)
        .await
        .unwrap();
    let after = service
        .get_chapter_list("alice", &book.book_url)
        .await
        .unwrap();

    assert_ne!(rebuilt.chapter_count, before.len());
    assert_eq!(rebuilt.latest_chapter_title.as_deref(), Some("02、重逢"));
    assert!(after.iter().any(|chapter| chapter.title == "01、初见"));
    assert!(after.iter().any(|chapter| chapter.title == "02、重逢"));
    let _ = std::fs::remove_dir_all(storage_dir);
}

#[tokio::test]
async fn txt_import_rejects_non_txt_files() {
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-reject-test-{}",
        std::process::id()
    ));
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);

    let err = service
        .import_txt_book("alice", "测试小说.md", "正文".as_bytes())
        .await
        .expect_err("non txt file should be rejected");

    assert!(err.to_string().contains(".txt"));
    let _ = std::fs::remove_dir_all(storage_dir);
}

#[tokio::test]
async fn txt_service_rejects_non_hash_local_txt_urls() {
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-path-test-{}",
        std::process::id()
    ));
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);

    let err = service
        .get_chapter_list("alice", "local-txt:/tmp/escape")
        .await
        .expect_err("absolute local txt paths should be rejected");

    assert!(err.to_string().contains("本地 TXT 地址无效"));
    let _ = std::fs::remove_dir_all(storage_dir);
}

#[tokio::test]
async fn txt_delete_removes_imported_book_files() {
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-delete-test-{}",
        std::process::id()
    ));
    if storage_dir.exists() {
        std::fs::remove_dir_all(&storage_dir).unwrap();
    }
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);
    let book = service
        .import_txt_book("alice", "待删除.txt", "第一章 开始\n正文".as_bytes())
        .await
        .unwrap();
    let chapters = service
        .get_chapter_list("alice", &book.book_url)
        .await
        .unwrap();

    assert!(service
        .delete_book_files("alice", &book.book_url)
        .await
        .unwrap());
    let err = service
        .get_content("alice", &chapters[0].url)
        .await
        .expect_err("deleted local txt content should not remain readable");

    assert!(err.to_string().contains("不存在") || err.to_string().contains("No such file"));
    let _ = std::fs::remove_dir_all(storage_dir);
}

#[tokio::test]
async fn txt_reimport_reuses_url_and_still_reads_the_new_file() {
    // 同一份文件名 + 同样内容会得到同一个 book_url（哈希只取名字与内容）。
    // 目录缓存必须跟着失效, 否则会拿旧分章的字节区间去切新文件。
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-reimport-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&storage_dir);
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);
    let text = "第一章 开始\n第一版正文。\n第二章 后来\n第二版正文。\n";

    let first = service
        .import_txt_book("alice", "同一本.txt", text.as_bytes())
        .await
        .unwrap();
    let before = service
        .get_chapter_list("alice", &first.book_url)
        .await
        .unwrap();
    // 先读一次把目录灌进缓存
    assert_eq!(
        service
            .get_content("alice", &before[1].url)
            .await
            .unwrap()
            .trim(),
        "第二版正文。"
    );

    let second = service
        .import_txt_book("alice", "同一本.txt", text.as_bytes())
        .await
        .unwrap();
    assert_eq!(first.book_url, second.book_url);

    let chapters = service
        .get_chapter_list("alice", &second.book_url)
        .await
        .unwrap();
    assert_eq!(chapters.len(), 2);
    assert_eq!(
        service
            .get_content("alice", &chapters[1].url)
            .await
            .unwrap()
            .trim(),
        "第二版正文。"
    );

    let _ = std::fs::remove_dir_all(storage_dir);
}

/// 正文按字节区间读取(不整本读盘): 章节序号跨越整本书时也要取到正确的一段。
#[tokio::test]
async fn txt_content_reads_only_the_chapter_byte_range() {
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-range-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&storage_dir);
    let service = reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);

    let mut text = String::new();
    for index in 1..=200 {
        text.push_str(&format!("第{index}章 标题\n这里是第{index}章正文。\n"));
    }
    let book = service
        .import_txt_book("alice", "多章.txt", text.as_bytes())
        .await
        .unwrap();
    let chapters = service
        .get_chapter_list("alice", &book.book_url)
        .await
        .unwrap();
    assert_eq!(chapters.len(), 200);

    let last = service
        .get_content("alice", &chapters[199].url)
        .await
        .unwrap();
    assert_eq!(last.trim(), "这里是第200章正文。");

    let _ = std::fs::remove_dir_all(storage_dir);
}

#[tokio::test]
async fn saving_same_named_local_txt_books_keeps_distinct_book_urls() {
    use reader_rust::crawler::http_client::HttpClient;
    use reader_rust::parser::rule_engine::RuleEngine;
    use reader_rust::service::book_service::BookService;
    use reader_rust::storage::cache::file_cache::FileCache;

    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-save-test-{}",
        std::process::id()
    ));
    if storage_dir.exists() {
        std::fs::remove_dir_all(&storage_dir).unwrap();
    }

    let local_service =
        reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);
    let book_service = BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(storage_dir.join("cache")),
        storage_dir.to_str().unwrap(),
    );

    let first = local_service
        .import_txt_book("alice", "同名小说.txt", "第一版正文".as_bytes())
        .await
        .unwrap();
    let second = local_service
        .import_txt_book("alice", "同名小说.txt", "第二版正文".as_bytes())
        .await
        .unwrap();

    book_service
        .save_book("alice", first.clone())
        .await
        .unwrap();
    book_service
        .save_book("alice", second.clone())
        .await
        .unwrap();
    let shelf = book_service.get_bookshelf("alice").await.unwrap();

    assert_ne!(first.book_url, second.book_url);
    assert_eq!(shelf.len(), 2);
    assert!(shelf.iter().any(|book| book.book_url == first.book_url));
    assert!(shelf.iter().any(|book| book.book_url == second.book_url));

    let _ = std::fs::remove_dir_all(storage_dir);
}

/// issue #33：`第一卷` 单独成章，但正文为空 —— 必须标 isVolume，
/// 否则前端会把它当成"书源正文解析为空"报错。
#[test]
fn txt_parser_marks_volume_headings_as_volume_chapters() {
    let text = "序章正文。\n\n第一卷\n\n第一章 初见\n第一章正文。\n\n第二章 重逢\n第二章正文。\n";
    let chapters = parse_txt_chapters("local-txt:volume", text);

    assert_eq!(chapters.len(), 4);
    assert_eq!(chapters[0].title, "序章");
    assert!(!chapters[0].is_volume);

    assert_eq!(chapters[1].title, "第一卷");
    assert!(chapters[1].is_volume, "卷标题必须标 isVolume");
    assert_eq!(chapters[1].content, "", "卷标题章正文为空");

    assert_eq!(chapters[2].title, "第一章 初见");
    assert!(!chapters[2].is_volume, "普通章节不能被误标成卷");
}

/// 卷名带副标题（`第一卷 风起云涌`）同样要认出来。
#[test]
fn txt_parser_marks_volume_with_subtitle() {
    let text = "第一卷 风起云涌\n\n第一章 初见\n正文。\n";
    let chapters = parse_txt_chapters("local-txt:volume-sub", text);

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "第一卷 风起云涌");
    assert!(chapters[0].is_volume);
}

/// 部/篇/集 也属于卷级标题。
#[test]
fn txt_parser_marks_other_volume_units() {
    for title in ["第二部", "第三篇", "第四集", "卷五"] {
        let text = format!("{title}\n\n第一章 正文\n内容。\n");
        let chapters = parse_txt_chapters("local-txt:unit", &text);
        assert!(chapters[0].is_volume, "{title} 应识别为卷级标题");
    }
}

/// 空正文但标题不是卷级（`第一章` 后紧跟 `第二章`）：不能标卷，
/// 否则真正的缺内容会被伪装成正常的卷标题页。
#[test]
fn txt_parser_does_not_mark_empty_chapter_as_volume() {
    let text = "第一章 空章\n第二章 正文\n第二章内容。\n";
    let chapters = parse_txt_chapters("local-txt:empty-not-volume", text);

    assert_eq!(chapters.len(), 2);
    assert!(!chapters[0].is_volume, "章级空章节不是卷标签");
    assert_eq!(chapters[0].content, "");
}

/// 带副标题的卷名后面若跟着引子，正文不空 —— 此时照常显示文字，不算卷页。
#[test]
fn txt_parser_volume_with_intro_is_not_empty() {
    let text = "第一卷 风起\n本卷引子。\n\n第一章 初见\n正文。\n";
    let chapters = parse_txt_chapters("local-txt:volume-intro", text);

    assert_eq!(chapters[0].title, "第一卷 风起");
    assert!(!chapters[0].is_volume, "有正文时不该被当成空白卷页");
    assert_eq!(chapters[0].content.trim(), "本卷引子。");
}

/// `【第一卷】` 这类成对括号写法要能识别成标题（issue #33 的次要问题）。
/// 修前它会被当成正文吞进上一章。
#[test]
fn txt_parser_recognises_bracketed_headings() {
    let text = "序章正文。\n\n【第一卷】\n\n第一章 初见\n第一章正文。\n";
    let chapters = parse_txt_chapters("local-txt:bracket", text);

    assert_eq!(chapters.len(), 3, "【第一卷】必须单独成章，不能被吞进序章");
    assert_eq!(chapters[0].title, "序章");
    assert_eq!(chapters[0].content.trim(), "序章正文。");
    assert_eq!(chapters[1].title, "【第一卷】");
    assert!(chapters[1].is_volume, "括号包裹的卷名同样是卷");
    assert_eq!(chapters[1].content, "");
    assert_eq!(chapters[2].title, "第一章 初见");
}

/// 括号包裹的**普通**章节也要认（`（第二章 初见）`），但不标卷。
#[test]
fn txt_parser_recognises_bracketed_normal_chapters() {
    let text = "（第一章 开始）\n正文一。\n（第二章 继续）\n正文二。\n";
    let chapters = parse_txt_chapters("local-txt:bracket-ch", text);

    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "（第一章 开始）");
    assert!(!chapters[0].is_volume);
    assert_eq!(chapters[0].content.trim(), "正文一。");
}

/// 正文里夹着的括号提示语不能误判成分章。
#[test]
fn txt_parser_ignores_bracketed_prose() {
    let text = "第一章 开始\n他看了一眼【此处删除】然后继续。\n第二章 结束\n正文二。\n";
    let chapters = parse_txt_chapters("local-txt:bracket-prose", text);

    assert_eq!(chapters.len(), 2, "正文中的【此处删除】不是标题");
    assert!(chapters[0].content.contains("【此处删除】"));
}
/// 旧版导入的书（chapters.json 里没有 isVolume）读出来也要能识别卷章，
/// 否则用户必须删书重导才能修好 issue #33。
#[tokio::test]
async fn legacy_index_without_is_volume_is_upgraded_on_read() {
    let storage_dir = std::env::temp_dir().join(format!(
        "reader-rust-local-txt-legacy-volume-{}",
        std::process::id()
    ));
    if storage_dir.exists() {
        std::fs::remove_dir_all(&storage_dir).unwrap();
    }
    let service =
        reader_rust::service::local_txt_book::LocalTxtBookService::new(&storage_dir);

    let text = "序章正文。\n\n第一卷\n\n第一章 初见\n第一章正文。\n";
    let book = service
        .import_txt_book("alice", "旧书.txt", text.as_bytes())
        .await
        .unwrap();

    // 把 chapters.json 改写成旧格式：抹掉 isVolume 字段。
    let book_dir = storage_dir
        .join("data")
        .join("alice")
        .join("local_books")
        .join(book.book_url.strip_prefix("local-txt:").unwrap());
    let index_path = book_dir.join("chapters.json");
    let raw = std::fs::read_to_string(&index_path).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&raw).unwrap();
    for chapter in value["chapters"].as_array_mut().unwrap() {
        chapter.as_object_mut().unwrap().remove("isVolume");
    }
    std::fs::write(&index_path, serde_json::to_string_pretty(&value).unwrap()).unwrap();

    let chapters = service
        .get_chapter_list("alice", &book.book_url)
        .await
        .unwrap();
    let volume = chapters.iter().find(|c| c.title == "第一卷").unwrap();
    assert!(volume.is_volume, "旧索引里的卷章必须在读取时补标");
    let normal = chapters.iter().find(|c| c.title == "第一章 初见").unwrap();
    assert!(!normal.is_volume);

    let _ = std::fs::remove_dir_all(storage_dir);
}
