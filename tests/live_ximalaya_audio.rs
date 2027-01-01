//! 现网回归（需网络，默认 `#[ignore]`）：验证有声书源（喜马拉雅类）的完整链路。
//!
//! 覆盖三件事：
//! 1. 目录脚本里 `book.type = 32`（书源 `bookSourceType` 仍为 0）能被宿主捕获；
//! 2. 检测到的类型能写回书架记录（书架记录是 `isAudioBook` 的依据）；
//! 3. 正文规则返回的内容是可直接播放的音频地址（带签名的 m4a 直链）。
//!
//! 只读取并复制本机 `storage` 目录到临时目录，不改动真实数据：
//!
//! ```powershell
//! $env:READER_LIVE_STORAGE = "$env:LOCALAPPDATA\Reader-L\data\storage"
//! $env:READER_LIVE_DB = "$env:LOCALAPPDATA\Reader-L\data\reader.db"
//! cargo test -p reader-rust --test live_ximalaya_audio -- --ignored --nocapture
//! ```
use reader_rust::crawler::http_client::HttpClient;
use reader_rust::model::book::{normalize_detected_media_type, Book, BOOK_TYPE_AUDIO};
use reader_rust::model::book_source::book_source_from_value;
use reader_rust::parser::rule_engine::RuleEngine;
use reader_rust::service::book_service::BookService;
use reader_rust::storage::cache::file_cache::FileCache;
use std::env;
use std::path::Path;
use uuid::Uuid;

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &dest)?;
        } else {
            std::fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "访问真实站点，需要本机已配置好的有声书源与 Cookie"]
async fn live_ximalaya_audio_book_detects_type_and_resolves_playable_url() {
    let Ok(storage) = env::var("READER_LIVE_STORAGE") else {
        eprintln!("skip: READER_LIVE_STORAGE 未设置");
        return;
    };
    let Ok(db_path) = env::var("READER_LIVE_DB") else {
        eprintln!("skip: READER_LIVE_DB 未设置");
        return;
    };
    let tmp = env::temp_dir().join(format!("reader-live-xmly-{}", Uuid::new_v4()));
    let storage_copy = tmp.join("storage");
    copy_dir(Path::new(&storage), &storage_copy).expect("copy storage");
    reader_rust::parser::js::set_js_storage_dir(&storage_copy);
    let http = HttpClient::new(20, None).expect("http client");
    reader_rust::parser::js::set_js_http_client(http.clone());
    let service = BookService::new(
        http.clone(),
        RuleEngine::new().expect("rule engine"),
        FileCache::new(storage_copy.join("cache")),
        storage_copy.to_string_lossy().as_ref(),
    );

    // 书架里找一本喜马拉雅的书（书源 bookSourceType 为 0 却是有声书的那种）
    let shelf_raw = std::fs::read_to_string(storage_copy.join("data/default/bookshelf.json"))
        .expect("read bookshelf.json");
    let shelf: Vec<Book> = serde_json::from_str(&shelf_raw).expect("parse bookshelf");
    let book = shelf
        .into_iter()
        .find(|b| b.origin.contains("ximalaya"))
        .expect("书架里没有喜马拉雅的书");
    let book_url = book.book_url.clone();

    // 书源从数据库读取
    let url = format!("sqlite://{}?mode=ro", db_path.replace('\\', "/"));
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .expect("open reader.db");
    let rows: Vec<(String,)> = sqlx::query_as(
        "select json from book_sources where book_source_name like '%喜马拉雅%'",
    )
    .fetch_all(&pool)
    .await
    .expect("query book_sources");
    let source_json: serde_json::Value = serde_json::from_str(
        &rows.first().expect("找不到喜马拉雅书源").0,
    )
    .expect("parse source json");
    let source = book_source_from_value(source_json).expect("source");

    // 1) 目录脚本 `book.type = 32` 被捕获
    let (chapters, detected) = service
        .get_chapter_list_with_cache_and_type_and_browser("default", &source, &book_url, true, None)
        .await
        .expect("toc");
    println!(
        "chapters={} detected={:?} first_url={}",
        chapters.len(),
        detected,
        chapters.first().map(|c| c.url.as_str()).unwrap_or("")
    );
    assert!(!chapters.is_empty(), "目录为空");
    let detected = detected.expect("目录脚本里的 book.type 应被捕获");
    assert_eq!(normalize_detected_media_type(detected), BOOK_TYPE_AUDIO);

    // 2) 检测结果写回书架记录
    let updated = service
        .update_shelf_book_media_type("default", &[book_url.as_str()], detected)
        .await
        .expect("update shelf book")
        .expect("书应在书架里");
    assert_ne!(updated.r#type.unwrap_or(0) & BOOK_TYPE_AUDIO, 0, "书架记录应带音频位");

    // 3) 正文规则返回可播放的音频地址。
    //    先删掉该章缓存：真实使用时旧的签名地址会过期（CDN 403），播放器出错后
    //    会带 refresh=1 重新走一遍正文规则，这里模拟的正是这条刷新路径。
    let _ = service
        .delete_chapter_cache("default", &book_url, &chapters[0].url)
        .await;
    let content = service
        .get_content("default", &book_url, &source, &chapters[0].url)
        .await
        .expect("content");
    let audio_url = content.trim().to_string();
    println!(
        "content={}",
        &audio_url.chars().take(90).collect::<String>()
    );
    assert!(audio_url.starts_with("http"), "正文应是音频地址, got {content:?}");
    assert!(
        audio_url.contains(".m4a") || audio_url.contains("/download/") || audio_url.contains(".mp3"),
        "不像是音频地址: {audio_url}"
    );

    // 4) 音频地址可直接播放（206/200 且为音频字节）
    let res = http
        .client()
        .get(&audio_url)
        .header(reqwest::header::RANGE, "bytes=0-1023")
        .send()
        .await
        .expect("audio request");
    println!(
        "audio status={} type={:?}",
        res.status(),
        res.headers().get(reqwest::header::CONTENT_TYPE)
    );
    assert!(res.status().is_success(), "音频地址不可访问: {}", res.status());
    let bytes = res.bytes().await.expect("audio body");
    assert!(bytes.len() > 16, "音频响应过短: {}", bytes.len());

    let _ = std::fs::remove_dir_all(&tmp);
}
