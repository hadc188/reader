use cookie_store::CookieStore;
use reqwest::{cookie::CookieStore as ReqwestCookieStore, header::HeaderValue};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use url::Url;

/// 每用户共享的 Cookie jar，按域名、路径和属性匹配请求。
pub struct SourceCookieJar {
    store: Mutex<CookieStore>,
    path: Option<PathBuf>,
}

impl SourceCookieJar {
    pub fn new(path: Option<PathBuf>) -> Self {
        let store = path.as_ref().and_then(|path| fs::read(path).ok())
            .and_then(|bytes| cookie_store::serde::json::load(bytes.as_slice()).ok())
            .unwrap_or_default();
        Self { store: Mutex::new(store), path }
    }

    /// 加载共享 Cookie，并迁移旧版按书源保存的 Cookie。
    pub fn new_shared(path: Option<PathBuf>, legacy_root: Option<&Path>) -> Self {
        let loaded = path
            .as_ref()
            .and_then(|path| fs::read(path).ok())
            .and_then(|bytes| cookie_store::serde::json::load(bytes.as_slice()).ok());
        let (store, should_persist, legacy_paths) = match loaded {
            Some(store) => (store, false, Vec::new()),
            None => {
                let (merged, legacy_paths) = merge_legacy_cookie_stores(legacy_root);
                let should_persist = path.is_some() && merged.iter_any().next().is_some();
                (merged, should_persist, legacy_paths)
            }
        };
        let jar = Self { store: Mutex::new(store), path };
        if should_persist {
            let store = jar.store.lock().unwrap_or_else(|e| e.into_inner());
            match jar.persist(&store) {
                Ok(()) => {
                    for path in legacy_paths {
                        let _ = fs::remove_file(path);
                    }
                }
                Err(err) => tracing::warn!("迁移共享 Cookie 失败: {err}"),
            }
        }
        jar
    }

    fn persist(&self, store: &CookieStore) -> anyhow::Result<()> {
        if let Some(path) = &self.path {
            let mut bytes = Vec::new();
            cookie_store::serde::json::save_incl_expired_and_nonpersistent(store, &mut bytes)
                .map_err(|e| anyhow::anyhow!("保存登录状态失败: {e}"))?;
            write_private_state(path, &bytes)?;
        }
        Ok(())
    }

    pub fn get(&self, url: &Url) -> String {
        let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut cookies = store.matches(url);
        // 与手机端 CookieStore 的单域名 Map 一致：同名 Cookie 只保留一个，更具体的作用域优先。
        cookies.sort_by(|a, b| {
            let a_suffix = matches!(a.domain, cookie_store::CookieDomain::Suffix(_));
            let b_suffix = matches!(b.domain, cookie_store::CookieDomain::Suffix(_));
            b_suffix
                .cmp(&a_suffix)
                .then_with(|| a.path.as_ref().len().cmp(&b.path.as_ref().len()))
        });
        let mut pairs: Vec<(&str, &str)> = Vec::new();
        for cookie in cookies {
            let name = cookie.name();
            if let Some((_, value)) = pairs.iter_mut().find(|(existing, _)| *existing == name) {
                *value = cookie.value();
            } else {
                pairs.push((name, cookie.value()));
            }
        }
        pairs
            .into_iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    /// 当前 jar 里的全部 Cookie（供注入验证窗口）。
    /// 保留域级与 host-only 的区别：`Suffix` 补回前导点，host-only 保持裸域名。
    pub fn snapshot(&self) -> Vec<crate::service::webview_cookies::CookieRecord> {
        self.store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter_any()
            .filter_map(cookie_record)
            .collect()
    }

    /// 只快照会发送给指定 URL 的 Cookie。
    pub fn snapshot_for_url(&self, url: &Url) -> Vec<crate::service::webview_cookies::CookieRecord> {
        self.store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter_any()
            .filter(|cookie| !cookie.is_expired() && cookie.matches(url))
            .filter_map(cookie_record)
            .collect()
    }

    pub fn set(&self, url: &Url, header: &str) -> anyhow::Result<()> {
        self.update(url, header, false)
    }

    /// 按完整作用域写入一条 Cookie（从浏览窗口回收会话时用）。
    /// 需要解析 `Domain` 属性，因此不能复用 `set`（`CookieStore::parse` 不解析 Domain）。
    pub fn set_detailed(
        &self,
        name: &str,
        value: &str,
        domain: &str,
        path: &str,
        secure: bool,
        http_only: bool,
        request_url: &Url,
    ) -> anyhow::Result<()> {
        let mut builder = cookie::Cookie::build((name.to_string(), value.to_string()))
            .path(path.to_string());
        // 只有带前导点才算域级 Cookie；不带点时由 cookie_store 按请求 URL 存为 host-only。
        let trimmed = domain.trim();
        if let Some(suffix) = trimmed.strip_prefix('.') {
            if !suffix.is_empty() {
                builder = builder.domain(suffix.to_string());
            }
        }
        if secure {
            builder = builder.secure(true);
        }
        if http_only {
            builder = builder.http_only(true);
        }
        let cookie = builder.build();
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = store.clone();
        remove_same_name_site_cookies(&mut next, request_url, name);
        next.insert_raw(&cookie, request_url)
            .map_err(|e| anyhow::anyhow!("写入 Cookie 失败: {e}"))?;
        self.persist(&next)?;
        *store = next;
        Ok(())
    }

    pub fn replace(&self, url: &Url, header: &str) -> anyhow::Result<()> {
        self.update(url, header, true)
    }

    /// 按名字移除该 URL 生效的 cookie。
    ///
    /// 面板页用 `document.cookie = 'x=; expires=<过去时间>'` 删除 cookie(退出登录),
    /// 这类写入必须把条目从 jar 去掉, 否则空值会被当成有效值发给上游。
    pub fn remove(&self, url: &Url, name: &str) -> anyhow::Result<()> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = store.clone();
        let keys = next.iter_any()
            .filter(|cookie| cookie.domain.matches(url) && cookie.name() == name)
            .filter_map(|cookie| Some((
                cookie.domain.as_cow()?.into_owned(),
                cookie.path.as_ref().to_string(),
                cookie.name().to_string(),
            )))
            .collect::<Vec<_>>();
        for (domain, path, name) in keys { next.remove(&domain, &path, &name); }
        self.persist(&next)?;
        *store = next;
        Ok(())
    }

    fn update(&self, url: &Url, header: &str, replace: bool) -> anyhow::Result<()> {
        HeaderValue::from_str(header).map_err(|_| anyhow::anyhow!("Cookie 格式无效"))?;
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = store.clone();
        if replace { remove_url_cookies(&mut next, url); }
        for pair in header.split(';').map(str::trim).filter(|pair| !pair.is_empty()) {
            let Some((name, _)) = pair.split_once('=') else { anyhow::bail!("Cookie 格式无效"); };
            anyhow::ensure!(!name.trim().is_empty(), "Cookie 格式无效");
            if !replace {
                remove_same_name_site_cookies(&mut next, url, name.trim());
            }
            next.parse(&format!("{pair}; Path=/"), url)
                .map_err(|_| anyhow::anyhow!("Cookie 格式无效"))?;
        }
        self.persist(&next)?;
        *store = next;
        Ok(())
    }

    pub fn clear_url(&self, url: &Url) -> anyhow::Result<()> {
        self.replace(url, "")
    }

    /// 清除站点根域下的 Cookie。
    pub fn clear_site(&self, url: &Url) -> anyhow::Result<()> {
        let Some(host) = url.host_str() else {
            return Ok(());
        };
        let site = crate::service::book_service::cookie_site_root(host);
        if site.is_empty() {
            return Ok(());
        }
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = store.clone();
        let keys = next
            .iter_any()
            .filter_map(|cookie| {
                let cookie_host = match &cookie.domain {
                    cookie_store::CookieDomain::Suffix(host)
                    | cookie_store::CookieDomain::HostOnly(host) => host.as_str(),
                    _ => return None,
                };
                if crate::service::book_service::cookie_site_root(cookie_host) != site {
                    return None;
                }
                Some((
                    cookie.domain.as_cow()?.into_owned(),
                    cookie.path.as_ref().to_string(),
                    cookie.name().to_string(),
                ))
            })
            .collect::<Vec<_>>();
        for (domain, path, name) in keys {
            next.remove(&domain, &path, &name);
        }
        self.persist(&next)?;
        *store = next;
        Ok(())
    }

    pub fn clear(&self) -> anyhow::Result<()> {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let empty = CookieStore::default();
        self.persist(&empty)?;
        *store = empty;
        Ok(())
    }
}

fn cookie_record(
    cookie: &cookie_store::Cookie<'static>,
) -> Option<crate::service::webview_cookies::CookieRecord> {
    let host = match &cookie.domain {
        cookie_store::CookieDomain::Suffix(host) => format!(".{host}"),
        cookie_store::CookieDomain::HostOnly(host) => host.clone(),
        // 无归属域的 Cookie 不注入窗口。
        _ => return None,
    };
    Some(crate::service::webview_cookies::CookieRecord {
        name: cookie.name().to_string(),
        value: cookie.value().to_string(),
        domain: host,
        path: cookie.path.as_ref().to_string(),
        secure: cookie.secure().unwrap_or(false),
        http_only: cookie.http_only().unwrap_or(false),
    })
}

fn merge_legacy_cookie_stores(legacy_root: Option<&Path>) -> (CookieStore, Vec<PathBuf>) {
    let Some(root) = legacy_root else {
        return (CookieStore::default(), Vec::new());
    };
    let Ok(entries) = fs::read_dir(root) else {
        return (CookieStore::default(), Vec::new());
    };
    let mut paths = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path().join("cookies.json"))
        .filter(|path| path.is_file())
        .collect::<Vec<_>>();
    paths.sort_by_key(|path| {
        fs::metadata(path)
            .and_then(|meta| meta.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
    });

    let mut merged = CookieStore::default();
    for path in &paths {
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(legacy) = cookie_store::serde::json::load(bytes.as_slice()) else {
            continue;
        };
        for cookie in legacy.iter_any() {
            if cookie.is_expired() {
                continue;
            }
            let Some(host) = cookie.domain.as_cow() else {
                continue;
            };
            let scheme = if cookie.secure().unwrap_or(false) {
                "https"
            } else {
                "http"
            };
            let Ok(anchor) = Url::parse(&format!("{scheme}://{host}/")) else {
                continue;
            };
            let mut builder = cookie::Cookie::build((
                cookie.name().to_string(),
                cookie.value().to_string(),
            ))
            .path(cookie.path.as_ref().to_string())
            .secure(cookie.secure().unwrap_or(false))
            .http_only(cookie.http_only().unwrap_or(false));
            if let cookie_store::CookieDomain::Suffix(domain) = &cookie.domain {
                builder = builder.domain(domain.clone());
            }
            if let cookie_store::CookieExpiration::AtUtc(expires) = &cookie.expires {
                builder = builder.expires(cookie::Expiration::DateTime(*expires));
            }
            if let Some(same_site) = cookie.same_site() {
                builder = builder.same_site(same_site);
            }
            let _ = merged.insert_raw(&builder.build(), &anchor);
        }
    }
    (merged, paths)
}

fn remove_url_cookies(store: &mut CookieStore, url: &Url) {
    let keys = store.iter_any().filter(|cookie| cookie.domain.matches(url))
        .filter_map(|cookie| Some((cookie.domain.as_cow()?.into_owned(), cookie.path.as_ref().to_string(), cookie.name().to_string())))
        .collect::<Vec<_>>();
    for (domain, path, name) in keys { store.remove(&domain, &path, &name); }
}

fn remove_same_name_site_cookies(store: &mut CookieStore, url: &Url, name: &str) {
    let Some(host) = url.host_str() else { return; };
    let site = crate::service::book_service::cookie_site_root(host);
    let keys = store
        .iter_any()
        .filter(|cookie| cookie.name() == name)
        .filter_map(|cookie| {
            let cookie_host = match &cookie.domain {
                cookie_store::CookieDomain::Suffix(host)
                | cookie_store::CookieDomain::HostOnly(host) => host.as_str(),
                _ => return None,
            };
            if !site.is_empty() && crate::service::book_service::cookie_site_root(cookie_host) != site {
                return None;
            }
            Some((
                cookie.domain.as_cow()?.into_owned(),
                cookie.path.as_ref().to_string(),
                cookie.name().to_string(),
            ))
        })
        .collect::<Vec<_>>();
    for (domain, path, name) in keys { store.remove(&domain, &path, &name); }
}

impl ReqwestCookieStore for SourceCookieJar {
    fn set_cookies(&self, headers: &mut dyn Iterator<Item = &HeaderValue>, url: &Url) {
        let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        for header in headers {
            if let Ok(value) = header.to_str() {
                if let Some(name) = value.split('=').next().map(str::trim).filter(|name| !name.is_empty()) {
                    remove_same_name_site_cookies(&mut store, url, name);
                }
                let _ = store.parse(value, url);
            }
        }
        if let Err(err) = self.persist(&store) { tracing::warn!("保存书源会话失败: {err}"); }
    }

    fn cookies(&self, url: &Url) -> Option<HeaderValue> {
        let value = self.get(url);
        if value.is_empty() { None } else { HeaderValue::from_str(&value).ok() }
    }
}

pub struct SourceSession {
    pub identity: String,
    pub source_url: String,
    pub cookies: Arc<SourceCookieJar>,
    state: Mutex<HashMap<String, String>>,
    state_path: Option<PathBuf>,
    request_times: tokio::sync::Mutex<std::collections::VecDeque<tokio::time::Instant>>,
}

impl SourceSession {
    pub fn new(
        user_ns: &str,
        source_url: &str,
        root: Option<&Path>,
        cookies: Arc<SourceCookieJar>,
    ) -> Self {
        let key = format!("{user_ns}::{source_url}");
        let dir = root.map(|root| root.join(crate::util::hash::md5_hex(&key)));
        let state_path = dir.as_ref().map(|dir| dir.join("state.json"));
        let state = state_path.as_ref().and_then(|path| fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        Self {
            identity: format!("{}::{key}", root.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()),
            source_url: source_url.to_string(),
            cookies,
            state: Mutex::new(state), state_path,
            request_times: tokio::sync::Mutex::new(std::collections::VecDeque::new()),
        }
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).get(key).cloned()
    }

    const TRUSTED_HOST_ROOTS_KEY: &'static str = "trustedHostRoots";

    pub fn trusted_host_roots(&self) -> Vec<String> {
        self.get(Self::TRUSTED_HOST_ROOTS_KEY)
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn trust_host_root(&self, url: &str) {
        let Ok(parsed) = Url::parse(url.trim()) else { return; };
        let Some(host) = parsed.host_str() else { return; };
        let root = crate::service::book_service::cookie_site_root(host);
        if root.is_empty() { return; }
        let mut roots = self.trusted_host_roots();
        if roots.iter().any(|item| item.eq_ignore_ascii_case(&root)) {
            return;
        }
        roots.push(root);
        if let Ok(raw) = serde_json::to_string(&roots) {
            let _ = self.put(Self::TRUSTED_HOST_ROOTS_KEY, Some(&raw));
        }
    }

    pub fn is_host_trusted(&self, host: &str) -> bool {
        let root = crate::service::book_service::cookie_site_root(host);
        if root.is_empty() { return false; }
        let source_root = Url::parse(self.source_url.trim()).ok()
            .and_then(|url| url.host_str().map(crate::service::book_service::cookie_site_root));
        if source_root.as_deref() == Some(root.as_str()) {
            return true;
        }
        self.trusted_host_roots()
            .iter()
            .any(|item| item.eq_ignore_ascii_case(&root))
    }

    pub fn put(&self, key: &str, value: Option<&str>) -> anyhow::Result<()> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = state.clone();
        match value {
            Some(value) => { next.insert(key.to_string(), value.to_string()); }
            None => { next.remove(key); }
        }
        if let Some(path) = &self.state_path { write_private_state(path, &serde_json::to_vec(&next)?)?; }
        *state = next;
        Ok(())
    }

    pub async fn request(&self, client: &reqwest::Client, req: super::fetcher::RequestSpec, rate: Option<&str>) -> anyhow::Result<super::fetcher::FetchResponse> {
        self.request_with(client, req, rate, false).await
    }

    /// 字节级请求: 与 [`Self::request`] 相同的限速/串行语义, 但请求体按原始字节
    /// 发送, 响应体不自动解压。
    pub async fn request_raw(&self, client: &reqwest::Client, req: super::fetcher::RequestSpec, rate: Option<&str>) -> anyhow::Result<super::fetcher::FetchResponse> {
        self.request_with(client, req, rate, true).await
    }

    async fn request_with(&self, client: &reqwest::Client, req: super::fetcher::RequestSpec, rate: Option<&str>, raw: bool) -> anyhow::Result<super::fetcher::FetchResponse> {
        // 只有最后一步的发送方式随 `raw` 变化, 限速/串行逻辑完全一致:
        // 用 `send` 收口, 避免在每条提前返回的分支里重复同一个 if/else。
        macro_rules! send {
            ($client:expr, $req:expr) => {
                if raw {
                    super::fetcher::fetch_raw_with_client($client, $req).await
                } else {
                    super::fetcher::fetch_with_client($client, $req).await
                }
            };
        }
        let rate = rate.unwrap_or("").trim();
        if rate.is_empty() || rate == "0" || req.url.starts_with("data:") {
            return send!(client, req);
        }
        let (limit, duration, serial) = if let Some((limit, window)) = rate.split_once('/') {
            match (limit.trim().parse::<usize>(), window.trim().parse::<u64>()) {
                (Ok(limit), Ok(window)) if limit > 0 => (limit, window, false),
                _ => return send!(client, req),
            }
        } else {
            match rate.parse::<u64>() {
                Ok(duration) => (1, duration, true),
                Err(_) => return send!(client, req),
            }
        };
        let mut starts = self.request_times.lock().await;
        let window = std::time::Duration::from_millis(duration);
        loop {
            let now = tokio::time::Instant::now();
            while starts.front().is_some_and(|start| now.duration_since(*start) >= window) { starts.pop_front(); }
            if starts.len() < limit { break; }
            tokio::time::sleep_until(*starts.front().unwrap() + window).await;
        }
        starts.push_back(tokio::time::Instant::now());
        if !serial {
            drop(starts);
            return send!(client, req);
        }
        // The guard releases even when a cancellable native request is dropped.
        let response = send!(client, req);
        drop(starts);
        response
    }
}

#[derive(Clone)]
pub struct SourceHttpContext {
    pub session: Arc<SourceSession>,
    pub client: reqwest::Client,
    /// 与 `client` 共享 cookie jar 但不跟随 3xx，按需懒构建。
    client_no_redirect: Arc<std::sync::OnceLock<reqwest::Client>>,
    pub proxy: Option<String>,
    pub timeout_secs: u64,
}

impl SourceHttpContext {
    pub(crate) fn new(
        session: Arc<SourceSession>,
        client: reqwest::Client,
        proxy: Option<String>,
        timeout_secs: u64,
    ) -> Self {
        Self {
            session,
            client,
            client_no_redirect: Arc::new(std::sync::OnceLock::new()),
            proxy,
            timeout_secs,
        }
    }

    pub fn client_no_redirect(&self) -> anyhow::Result<reqwest::Client> {
        if let Some(existing) = self.client_no_redirect.get() {
            return Ok(existing.clone());
        }
        let built = crate::crawler::http_client::build_source_client_no_redirect(
            self.timeout_secs,
            self.proxy.as_deref(),
            self.session.cookies.clone(),
        )?;
        Ok(self.client_no_redirect.get_or_init(|| built).clone())
    }
}

pub(crate) fn write_private_state(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent)?; }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)?;
    Ok(())
}
