//! 登录窗口回收 Cookie 时的作用域语义。
//!
//! 症状：在独立窗口完成人机验证后，关窗回到面板仍检测不到 `cf_clearance`。
//!
//! 根因在 `set_source_window_cookies`：拼成 `name=value; Path=/` 交给
//! `SourceCookieJar::set` 时会丢失 Domain，Cookie 退化成 host-only；
//! Cloudflare 的 `cf_clearance` 作用域是父域，子域书源地址因此取不到。
//!
//! 修法：`SourceCookieJar::set_detailed` 显式携带 Domain 写入 CookieStore。
use reader_rust::{
    crawler::{http_client::HttpClient, source_session::SourceCookieJar},
    model::book_source::BookSource,
    parser::{js::eval_js, rule_engine::RuleEngine},
    service::{
        book_service::BookService,
        webview_cookies::CookieRecord,
    },
    storage::cache::file_cache::FileCache,
};
use url::Url;

fn jar() -> SourceCookieJar {
    SourceCookieJar::new(None)
}

fn anchor() -> Url {
    Url::parse("https://www.example.com/").unwrap()
}

/// `cf_clearance` 带父域 Domain 时必须对子域可见。
#[test]
fn parent_domain_cookie_is_visible_to_subdomain() {
    let jar = jar();
    jar.set_detailed("cf_clearance", "tok123", ".example.com", "/", true, true, &anchor())
        .expect("写入应成功");

    assert_eq!(
        jar.get(&Url::parse("https://www.example.com").unwrap()),
        "cf_clearance=tok123",
        "带 Domain=.example.com 的 cookie 必须对 www 子域可见（修复前为空）"
    );
    assert_eq!(
        jar.get(&Url::parse("https://example.com").unwrap()),
        "cf_clearance=tok123",
        "上级域自身也可见"
    );
    // 不相关的域不能拿到
    assert_eq!(jar.get(&Url::parse("https://other.com").unwrap()), "");
}

/// 站点精确指定 `www.example.com` 时，不能泄漏给裸域或其它子域。
#[test]
fn exact_host_cookie_stays_scoped() {
    let jar = jar();
    jar.set_detailed("sid", "abc", "www.example.com", "/", true, false, &anchor())
        .expect("写入应成功");

    assert_eq!(
        jar.get(&Url::parse("https://www.example.com").unwrap()),
        "sid=abc"
    );
    assert_eq!(
        jar.get(&Url::parse("https://example.com").unwrap()),
        "",
        "精确 host 的 cookie 不应泄漏给裸域"
    );
    assert_eq!(
        jar.get(&Url::parse("https://m.example.com").unwrap()),
        "",
        "精确 host 的 cookie 不应泄漏给其它子域"
    );
}

/// 没有 Domain 属性（host-only）时，归属写入锚点所在的 host。
#[test]
fn host_only_cookie_uses_anchor_host() {
    let jar = jar();
    jar.set_detailed("hostonly", "v", "", "/", true, false, &anchor())
        .expect("写入应成功");

    assert_eq!(
        jar.get(&Url::parse("https://www.example.com").unwrap()),
        "hostonly=v"
    );
    assert_eq!(
        jar.get(&Url::parse("https://example.com").unwrap()),
        "",
        "host-only cookie 不应升级成域级"
    );
}

/// 同名 cookie 以新值覆盖，不产生重复项。
#[test]
fn rewriting_same_cookie_replaces_value() {
    let jar = jar();
    jar.set_detailed("cf_clearance", "old", ".example.com", "/", true, true, &anchor())
        .unwrap();
    jar.set_detailed("cf_clearance", "new", ".example.com", "/", true, true, &anchor())
        .unwrap();

    // 用户在窗口里重新验证过一次，jar 里应是新值且只有一份。
    let got = jar.get(&Url::parse("https://www.example.com").unwrap());
    assert_eq!(got, "cf_clearance=new");
}

/// 多个键按 `name=value; name2=value2` 拼接（书源脚本里 `indexOf('cf_clearance')` 依赖这个形态）。
#[test]
fn multiple_cookies_are_joined() {
    let jar = jar();
    jar.set_detailed("cf_clearance", "tok", ".example.com", "/", true, true, &anchor())
        .unwrap();
    jar.set_detailed("__cf_bm", "bm", ".example.com", "/", true, true, &anchor())
        .unwrap();

    let got = jar.get(&Url::parse("https://www.example.com").unwrap());
    assert!(got.contains("cf_clearance=tok"), "实际: {got}");
    assert!(got.contains("__cf_bm=bm"), "实际: {got}");
}

fn record(name: &str, value: &str, domain: &str, path: &str, http_only: bool) -> CookieRecord {
    CookieRecord {
        name: name.to_string(),
        value: value.to_string(),
        domain: domain.to_string(),
        path: path.to_string(),
        secure: true,
        http_only,
    }
}

/// 同站过滤、域级恢复与子域 host-only。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn window_cookie_sync_filters_foreign_domains_and_keeps_subdomain_scope() {
    let root = std::env::temp_dir().join(format!("reader-cookie-sync-{}", uuid::Uuid::new_v4()));
    let service = BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(root.join("cache")),
        root.to_str().unwrap(),
    );
    let source = BookSource {
        book_source_url: "https://www.example.com/novel".into(),
        ..Default::default()
    };
    let read = |code: &str| {
        service
            .source_scope("default", &source, || eval_js(code, "", ""))
            .unwrap()
            .unwrap()
    };
    read("cookie.setCookie('https://www.example.com/novel','PHPSESSID=jar-valid; Path=/')");

    // 外站窗口不回写。
    let foreign_page_cookies = vec![
        record("PHPSESSID", "stale-webview", "example.com", "/", true),
        record("logged_in", "no", "other.example.org", "/", true),
    ];
    let written = service
        .set_source_window_cookies(
            "https://www.example.com/novel",
            Some("https://other.example.org/issues"),
            &foreign_page_cookies,
        )
        .await
        .unwrap();
    assert_eq!(written, 0, "外站页面关闭不应回写书源 Cookie");
    let cookie = read("cookie.getCookie('https://www.example.com/')");
    assert!(cookie.contains("PHPSESSID=jar-valid"), "实际: {cookie}");
    assert!(!cookie.contains("logged_in") && !cookie.contains("stale-webview"));

    // 同站窗口过滤外站 Cookie。
    let login_cookies = vec![
        record("PHPSESSID", "new-session", "example.com", "/", true),
        record("terms", "ok", "accounts.example.com", "/", false),
        record("_octo", "gh", "other.example.org", "/", false),
    ];
    let written = service
        .set_source_window_cookies(
            "https://www.example.com/novel",
            Some("https://accounts.example.com/login"),
            &login_cookies,
        )
        .await
        .unwrap();
    assert_eq!(written, 2);
    let cookie = read("cookie.getCookie('https://www.example.com/')");
    assert!(cookie.contains("PHPSESSID=new-session"), "实际: {cookie}");
    assert!(!cookie.contains("_octo") && !cookie.contains("terms=ok"));
    let accounts = read("cookie.getCookie('https://accounts.example.com/')");
    assert!(accounts.contains("terms=ok"), "实际: {accounts}");
    assert!(accounts.contains("PHPSESSID=new-session"), "域级会话应对子域可见: {accounts}");
    let nested = read("cookie.getCookie('https://m.accounts.example.com/')");
    assert!(!nested.contains("terms=ok"), "accounts 的 host-only Cookie 不应升级成域级: {nested}");
}

/// 同名 Cookie 只保留一份，且更具体的作用域覆盖域级。
#[test]
fn same_name_cookies_are_deduplicated_by_specificity() {
    let jar = jar();
    let www = Url::parse("https://www.example.com/").unwrap();
    jar.set_detailed("sid", "parent", ".example.com", "/", true, true, &www).unwrap();
    jar.set_detailed("sid", "host", "", "/", true, true, &www).unwrap();
    let got = jar.get(&www);
    assert_eq!(got, "sid=host", "同名 Cookie 应只出现一次: {got}");

    // 再次写入域级同名 Cookie 时清理子域旧项，避免两份值并存。
    jar.set_detailed("sid", "parent2", ".example.com", "/", true, true, &www).unwrap();
    let got = jar.get(&www);
    assert_eq!(got, "sid=parent2", "实际: {got}");
}

/// 窗口 Cookie 缺少 domain 时回退到页面 host，而不是书源主域。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn empty_domain_window_cookie_uses_page_host() {
    let root = std::env::temp_dir().join(format!("reader-cookie-empty-domain-{}", uuid::Uuid::new_v4()));
    let service = BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(root.join("cache")),
        root.to_str().unwrap(),
    );
    let source = BookSource {
        book_source_url: "https://www.example.com/novel".into(),
        ..Default::default()
    };
    let read = |code: &str| {
        service
            .source_scope("default", &source, || eval_js(code, "", ""))
            .unwrap()
            .unwrap()
    };
    let written = service
        .set_source_window_cookies(
            "https://www.example.com/novel",
            Some("https://accounts.example.com/login"),
            &[record("terms", "ok", "", "/", false)],
        )
        .await
        .unwrap();
    assert_eq!(written, 1);
    let accounts = read("cookie.getCookie('https://accounts.example.com/')");
    assert!(accounts.contains("terms=ok"), "实际: {accounts}");
    let www = read("cookie.getCookie('https://www.example.com/')");
    assert!(!www.contains("terms=ok"), "空 domain 不应污染书源主域: {www}");
}

/// 书源 301 跳转后的新域名允许回收 Cookie，未跳转过的外站仍被拒绝。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redirected_site_cookie_is_recovered_after_trusted_window_host() {
    let root = std::env::temp_dir().join(format!("reader-cookie-redirect-{}", uuid::Uuid::new_v4()));
    let service = BookService::new(
        HttpClient::new(5, None).unwrap(),
        RuleEngine::new().unwrap(),
        FileCache::new(root.join("cache")),
        root.to_str().unwrap(),
    );
    let source = BookSource {
        book_source_url: "https://source.test/".into(),
        ..Default::default()
    };
    let before = service
        .set_source_window_cookies(
            &source.book_source_url,
            Some("https://redirect.test/"),
            &[record("cf_clearance", "token", ".redirect.test", "/", true)],
        )
        .await
        .unwrap();
    assert_eq!(before, 0);
    assert!(!service
        .source_window_allows_url(&source.book_source_url, "https://redirect.test/")
        .await);

    service
        .trust_source_window_host(&source.book_source_url, "https://redirect.test/")
        .await;
    assert!(service
        .source_window_allows_url(&source.book_source_url, "https://redirect.test/")
        .await);
    let written = service
        .set_source_window_cookies(
            &source.book_source_url,
            Some("https://redirect.test/"),
            &[record("cf_clearance", "token", ".redirect.test", "/", true)],
        )
        .await
        .unwrap();
    assert_eq!(written, 1);

    let read = |code: &str| {
        service
            .source_scope("default", &source, || eval_js(code, "", ""))
            .unwrap()
            .unwrap()
    };
    let cookie = read("cookie.getCookie('https://redirect.test/')");
    assert!(cookie.contains("cf_clearance=token"), "实际: {cookie}");
}

/// 窗口页面状态默认必须是 fail-closed：读不到状态时不能当作验证通过。
#[test]
fn default_window_page_state_is_fail_closed() {
    let state = reader_rust::service::webview_cookies::WindowPageState::default();
    assert!(!state.resolved);
    assert!(!state.ready);
    assert!(state.challenge);
    assert!(state.html.is_empty());
}

/// 未变化的旧 Cookie 不回写覆盖新会话。
#[test]
fn unchanged_stale_window_cookie_is_not_written_back_over_newer_jar_cookie() {
    let window_before = vec![record("PHPSESSID", "old-webview", "example.com", "/", true)];
    let jar_before = vec![record("PHPSESSID", "new-jar", "www.example.com", "/", true)];
    let current = vec![
        record("PHPSESSID", "old-webview", "example.com", "/", true),
        record("fresh_cookie", "v", "example.com", "/", false),
    ];
    let kept = reader_rust::service::webview_cookies::filter_window_cookie_updates(
        current,
        &window_before,
        &jar_before,
    );
    let names: Vec<&str> = kept.iter().map(|cookie| cookie.name.as_str()).collect();
    assert_eq!(names, vec!["fresh_cookie"]);

    // 值变化时必须回收新会话。
    let logged_in = vec![record("PHPSESSID", "brand-new", "example.com", "/", true)];
    let kept = reader_rust::service::webview_cookies::filter_window_cookie_updates(
        logged_in,
        &window_before,
        &jar_before,
    );
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].value, "brand-new");
}

#[test]
fn changed_cookies_with_the_same_name_and_path_on_different_domains_are_all_kept() {
    let kept = reader_rust::service::webview_cookies::filter_window_cookie_updates(
        vec![
            record("sid", "root", ".example.com", "/", true),
            record("sid", "accounts", ".accounts.example.com", "/", true),
        ],
        &[
            record("sid", "old-root", ".example.com", "/", true),
            record("sid", "old-accounts", ".accounts.example.com", "/", true),
        ],
        &[],
    );

    assert_eq!(kept.len(), 2, "不同域的 Cookie 不能按同名同路径互相覆盖");
    assert!(kept.iter().any(|cookie| cookie.domain == ".example.com"));
    assert!(kept
        .iter()
        .any(|cookie| cookie.domain == ".accounts.example.com"));
}
