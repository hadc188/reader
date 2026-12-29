use axum::routing::get;
use axum::Router;
use reader_rust::crawler::http_client::HttpClient;
use reader_rust::model::book_source::book_source_from_value;
use reader_rust::parser::rule_engine::RuleEngine;
use reader_rust::service::book_service::BookService;
use reader_rust::storage::cache::file_cache::FileCache;
use uuid::Uuid;

fn source(base: &str) -> reader_rust::model::book_source::BookSource {
    book_source_from_value(serde_json::json!({
        "bookSourceName": "目录元数据",
        "bookSourceUrl": base,
        "ruleToc": {
            "chapterList": "li",
            "chapterName": "a@text",
            "chapterUrl": "a@href",
            "isVolume": "@class",
            "isVip": "@data-vip",
            "isPay": "@data-pay",
            "updateTime": "@data-tag",
            "nextTocUrl": "a.next@href"
        }
    }))
    .unwrap()
}

fn page(number: u8) -> String {
    let edge = if number == 1 {
        r#"<a class="next" href="/toc/2">下一页</a>"#
    } else {
        ""
    };
    format!(
        r#"<ul>
<li class="volume"><a href="/volume/{number}">第{number}卷</a></li>
<li data-vip="1" data-pay="1" data-tag="tag-{number}"><a href="/chapter/{number}">第{number}章</a></li>
{edge}
</ul>"#
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pagination_preserves_chapter_flags_and_tag() -> anyhow::Result<()> {
    let router = Router::new()
        .route("/toc/1", get(|| async { page(1) }))
        .route("/toc/2", get(|| async { page(2) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", listener.local_addr()?);
    let server = tokio::spawn(async move { axum::serve(listener, router).await });

    let result: anyhow::Result<()> = async {
        let source = source(&base);
        let root = std::env::temp_dir().join(format!("reader-toc-meta-{}", Uuid::new_v4()));
        let service = BookService::new(
            HttpClient::new(10, None)?,
            RuleEngine::new()?,
            FileCache::new(root.join("cache")),
            root.to_string_lossy().as_ref(),
        );
        let first = service
            .get_chapter_list("default", &source, &format!("{base}/toc/1"))
            .await?;
        assert_eq!(first.len(), 4);
        assert!(first[0].is_volume);
        assert!(first[1].is_vip && first[1].is_pay);
        assert_eq!(first[1].tag.as_deref(), Some("tag-1"));

        let (head, pagination) = service
            .get_chapter_list_first_page("other", &source, &format!("{base}/toc/1"))
            .await?;
        let tail = service.fetch_remaining_chapters(pagination).await?;
        assert_eq!(head.len(), 2);
        assert!(head[0].is_volume);
        assert!(head[1].is_vip && head[1].is_pay);
        assert_eq!(tail.len(), 2);
        assert_eq!(tail[0].title, "第2卷");
        assert!(tail[0].is_volume);
        assert!(tail[1].is_vip && tail[1].is_pay);
        assert_eq!(tail[1].tag.as_deref(), Some("tag-2"));
        Ok(())
    }
    .await;
    server.abort();
    result
}
