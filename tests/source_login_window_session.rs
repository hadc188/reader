//! 验证窗口与书源请求之间的 Cookie 作用域测试。
use reader_rust::crawler::source_session::SourceCookieJar;
use url::Url;

fn anchor() -> Url {
    Url::parse("https://www.example.test/").unwrap()
}

/// 域级 Cookie 快照保留前导点。
#[test]
fn snapshot_keeps_domain_suffix_marker() {
    let jar = SourceCookieJar::new(None);
    jar.set_detailed("cf_clearance", "tok", ".example.test", "/", true, true, &anchor())
        .expect("写入应成功");

    let snapshot = jar.snapshot();
    let cookie = snapshot
        .iter()
        .find(|c| c.name == "cf_clearance")
        .expect("应能快照出 cf_clearance");

    assert_eq!(
        cookie.domain, ".example.test",
        "域级 Cookie 应保留前导点"
    );
    assert!(cookie.http_only);
    assert!(cookie.secure);
}

/// host-only Cookie 快照不带前导点。
#[test]
fn snapshot_keeps_host_only_cookie_scoped() {
    let jar = SourceCookieJar::new(None);
    jar.set_detailed("sid", "abc", "www.example.test", "/", true, false, &anchor())
        .expect("写入应成功");

    let cookie = jar
        .snapshot()
        .into_iter()
        .find(|c| c.name == "sid")
        .expect("应能快照出 sid");
    assert_eq!(cookie.domain, "www.example.test");
}

/// 快照重建后保持作用域。
#[test]
fn snapshot_reinjection_preserves_scope() {
    let source = SourceCookieJar::new(None);
    source
        .set_detailed("cf_clearance", "tok", ".example.test", "/", true, true, &anchor())
        .unwrap();

    let target = SourceCookieJar::new(None);
    for cookie in source.snapshot() {
        target
            .set_detailed(
                &cookie.name,
                &cookie.value,
                &cookie.domain,
                &cookie.path,
                cookie.secure,
                cookie.http_only,
                &anchor(),
            )
            .unwrap();
    }

    assert_eq!(
        target.get(&Url::parse("https://www.example.test").unwrap()),
        "cf_clearance=tok",
        "域级 Cookie 应对子域生效"
    );
}

/// 空 jar 不产生记录。
#[test]
fn empty_jar_snapshots_nothing() {
    assert!(SourceCookieJar::new(None).snapshot().is_empty());
}

/// 快照包含全部 Cookie。
#[test]
fn snapshot_contains_all_cookies() {
    let jar = SourceCookieJar::new(None);
    jar.set_detailed("cf_clearance", "tok", ".example.test", "/", true, true, &anchor())
        .unwrap();
    jar.set_detailed("__cf_bm", "bm", ".example.test", "/", true, true, &anchor())
        .unwrap();
    jar.set_detailed("PHPSESSID", "sid", "www.example.test", "/", true, false, &anchor())
        .unwrap();

    let names: Vec<String> = jar.snapshot().into_iter().map(|c| c.name).collect();
    assert_eq!(names.len(), 3, "实际: {names:?}");
    for expected in ["cf_clearance", "__cf_bm", "PHPSESSID"] {
        assert!(names.iter().any(|n| n == expected), "缺少 {expected}");
    }
}

#[test]
fn shared_store_migration_preserves_path_and_removes_legacy_file() {
    let root = std::env::temp_dir().join(format!(
        "reader-cookie-migration-{}",
        uuid::Uuid::new_v4()
    ));
    let legacy_root = root.join("source-state");
    let legacy_dir = legacy_root.join("legacy-source");
    std::fs::create_dir_all(&legacy_dir).unwrap();
    let legacy_file = legacy_dir.join("cookies.json");
    let legacy = SourceCookieJar::new(Some(legacy_file.clone()));
    legacy
        .set_detailed(
            "cf_clearance",
            "tok",
            ".example.test",
            "/book",
            true,
            true,
            &Url::parse("https://www.example.test/book/1").unwrap(),
        )
        .unwrap();
    drop(legacy);

    let shared = SourceCookieJar::new_shared(
        Some(root.join("cookie-store/default/cookies.json")),
        Some(&legacy_root),
    );

    assert_eq!(
        shared.get(&Url::parse("https://www.example.test/book/2").unwrap()),
        "cf_clearance=tok"
    );
    assert!(shared
        .get(&Url::parse("https://www.example.test/other").unwrap())
        .is_empty());
    assert!(!legacy_file.exists());
    let _ = std::fs::remove_dir_all(root);
}
