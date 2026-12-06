use reader_rust::api::commands::book::prune_missing_local_books_with;
use reader_rust::crawler::http_client::HttpClient;
use reader_rust::model::book::Book;
use reader_rust::parser::rule_engine::RuleEngine;
use reader_rust::service::book_service::BookService;
use reader_rust::service::local_epub_book::LocalEpubBookService;
use reader_rust::service::local_pdf_book::LocalPdfBookService;
use reader_rust::service::local_txt_book::LocalTxtBookService;
use reader_rust::storage::cache::file_cache::FileCache;

fn book(name: &str, book_url: &str, origin: &str) -> Book {
    Book {
        name: name.to_string(),
        book_url: book_url.to_string(),
        origin: origin.to_string(),
        ..Default::default()
    }
}

/// 恢复后书架上可能只剩「元数据还在、正文文件已经没了」的本地书：点开必报错。
/// 清理只应删掉这类记录 —— 网络书与正文仍能读到的本地书必须原样保留。
#[tokio::test]
async fn prunes_only_local_books_whose_content_file_is_missing() {
    let storage = std::env::temp_dir().join(format!(
        "reader-prune-local-books-{}",
        uuid::Uuid::new_v4()
    ));
    tokio::fs::create_dir_all(&storage).await.unwrap();

    let service = BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(storage.join("cache")),
        storage.to_str().unwrap(),
    );
    service
        .save_books(
            "default",
            vec![
                book("网络书", "https://example.test/book", "https://example.test"),
                book("有效本地书", "local-txt:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "local-txt"),
                book("有效EPUB", "local-epub:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "local-epub"),
                book("有效PDF", "local-pdf:ffffffffffffffffffffffffffffffff", "local-pdf"),
                book("失效本地书", "local-txt:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "local-txt"),
                book("失效EPUB", "local-epub:cccccccccccccccccccccccccccccccc", "local-epub"),
                book("失效PDF", "local-pdf:dddddddddddddddddddddddddddddddd", "local-pdf"),
            ],
        )
        .await
        .unwrap();

    // 三本本地书还有正文文件，其余三本的目录都不存在。
    let valid_dir = storage
        .join("data")
        .join("default")
        .join("local_books")
        .join("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    tokio::fs::create_dir_all(&valid_dir).await.unwrap();
    tokio::fs::write(valid_dir.join("book.txt"), "第一章 测试\n正文")
        .await
        .unwrap();

    let valid_epub_dir = storage
        .join("data")
        .join("default")
        .join("local_books")
        .join("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
    tokio::fs::create_dir_all(&valid_epub_dir).await.unwrap();
    tokio::fs::write(valid_epub_dir.join("original.epub"), b"epub")
        .await
        .unwrap();

    let valid_pdf_dir = storage
        .join("data")
        .join("default")
        .join("local_books")
        .join("ffffffffffffffffffffffffffffffff");
    tokio::fs::create_dir_all(&valid_pdf_dir).await.unwrap();
    tokio::fs::write(valid_pdf_dir.join("book.pdf"), b"%PDF-1.4")
        .await
        .unwrap();

    let removed = prune_missing_local_books_with(
        &service,
        &LocalTxtBookService::new(&storage),
        &LocalEpubBookService::new(&storage),
        &LocalPdfBookService::new(&storage),
    )
    .await
    .unwrap();

    let removed = removed["removed"].as_array().unwrap();
    assert_eq!(removed.len(), 3);
    assert!(removed
        .iter()
        .any(|item| item["bookUrl"] == "local-txt:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"));
    assert!(removed
        .iter()
        .any(|item| item["bookUrl"] == "local-epub:cccccccccccccccccccccccccccccccc"));
    assert!(removed
        .iter()
        .any(|item| item["bookUrl"] == "local-pdf:dddddddddddddddddddddddddddddddd"));

    let remaining = service.get_bookshelf("default").await.unwrap();
    let urls: Vec<&str> = remaining
        .iter()
        .map(|book| book.book_url.as_str())
        .collect();
    assert_eq!(
        urls,
        vec![
            "https://example.test/book",
            "local-txt:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "local-epub:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            "local-pdf:ffffffffffffffffffffffffffffffff",
        ]
    );

    let _ = tokio::fs::remove_dir_all(&storage).await;
}
