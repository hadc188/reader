use reader_rust::{
    crawler::http_client::HttpClient,
    model::book_source::BookSource,
    parser::rule_engine::RuleEngine,
    service::book_service::BookService,
    storage::cache::file_cache::FileCache,
};
use std::collections::HashMap;
use uuid::Uuid;

#[test]
fn explore_refresh_action_invalidates_generated_kinds_cache() {
    let state_key = format!("panel-{}", Uuid::new_v4());
    let source = BookSource {
        book_source_name: "Explore cache".to_string(),
        book_source_url: "https://explore-cache.example".to_string(),
        explore_url: Some(format!(
            r#"@js:(function(){{var p=cache.get("{state_key}")||"first";return JSON.stringify([
                {{title:p,type:"button",action:"cache.put('{state_key}','second');source.refreshExplore();java.refreshExplore()"}},
                {{title:"entry",url:"/entry"}}
            ]);}})()"#
        )),
        ..Default::default()
    };
    let root = std::env::temp_dir().join(format!("reader-explore-refresh-{}", Uuid::new_v4()));
    let service = BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(root.join("cache")),
        root.to_str().unwrap(),
    );

    let before = service.explore_kinds(&source).unwrap();
    assert_eq!(before[0].title, "first");
    let outcome = service
        .explore_action(
            &source,
            before[0].action.as_deref().unwrap(),
            &HashMap::new(),
        )
        .unwrap();
    assert!(outcome.explore_refresh);
    let after = service.explore_kinds(&source).unwrap();
    assert_eq!(after[0].title, "second");
    assert_eq!(after[1].url.as_deref(), Some("/entry"));

    let _ = std::fs::remove_dir_all(root);
}
