//! 从独立登录/验证窗口读回 Cookie、localStorage 与页面状态，并同步回书源会话。

#[derive(Debug, Clone)]
pub struct CookieRecord {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
}

#[derive(Debug, Clone)]
pub struct WindowPageState {
    pub storage: Vec<(String, String)>,
    /// 页面状态读取成功；失败或解析失败时保持 false。
    pub resolved: bool,
    pub ready: bool,
    pub challenge: bool,
    pub html: String,
}

impl Default for WindowPageState {
    fn default() -> Self {
        Self {
            storage: Vec::new(),
            resolved: false,
            ready: false,
            challenge: true,
            html: String::new(),
        }
    }
}

/// 页面挑战检测脚本，对齐 legado 的挑战页判定。
pub const CHALLENGE_DETECTION_JS: &str = r#"
function __readerChallengeState(deep) {
  try {
    var title = (document.title || '').trim();
    var bodyText = '';
    if (document.body && document.body.innerText) {
      bodyText = String(document.body.innerText).slice(0, 4000);
    }
    var challengeTitle = /^(Just a moment|请稍候|请稍等|Checking your browser|Attention Required|Security verification)/i.test(title);
    var challengeText = /verifying you are human|verify you are human|checking if the site connection is secure|please stand by, while we are checking your browser|enable javascript and cookies to continue|正在验证您是否是真人|检查您是否为真人|请稍候，正在检查您的浏览器/i.test(bodyText);
    var cfOpt = !!window._cf_chl_opt;
    var challengeDom = !!(document.querySelector && document.querySelector('#challenge-form, #challenge-running, #challenge-stage, .cf-turnstile, #cf-please-wait, #challenge-error-text, [name="cf-turnstile-response"]'));
    var ready = document.readyState === 'complete' || document.readyState === 'interactive';
    var challenge = challengeTitle
      || challengeText
      || (cfOpt && (challengeDom || !ready || (deep !== false && !bodyText.trim())));
    return {
      failed: false,
      challenge: !!challenge,
      cfOpt: cfOpt,
      ready: ready,
      textLength: bodyText.trim().length
    };
  } catch (e) {
    return { failed: true, challenge: true, cfOpt: false, ready: false, textLength: 0 };
  }
}
"#;

/// 读出窗口当前可见的全部 Cookie（跨所有域）。
pub fn read_all(window: &tauri::WebviewWindow) -> anyhow::Result<Vec<CookieRecord>> {
    let cookies = window
        .cookies()
        .map_err(|err| anyhow::anyhow!("读取 Cookie 失败: {err}"))?;
    Ok(to_records(cookies))
}

/// 只读当前页面 URL 可见的 Cookie，对齐手机端 `CookieManager.getCookie(url)`。
pub fn read_for_url(
    window: &tauri::WebviewWindow,
    page_url: &str,
) -> anyhow::Result<Vec<CookieRecord>> {
    let url = url::Url::parse(page_url.trim())
        .map_err(|err| anyhow::anyhow!("页面地址无效: {err}"))?;
    let cookies = window
        .cookies_for_url(url)
        .map_err(|err| anyhow::anyhow!("读取 Cookie 失败: {err}"))?;
    Ok(to_records(cookies))
}

fn to_records(
    cookies: Vec<tauri::webview::Cookie<'static>>,
) -> Vec<CookieRecord> {
    cookies
        .into_iter()
        .filter(|cookie| !cookie.name().is_empty())
        .map(|cookie| CookieRecord {
            name: cookie.name().to_string(),
            value: cookie.value().to_string(),
            domain: cookie.domain().unwrap_or_default().to_string(),
            path: cookie.path().unwrap_or("/").to_string(),
            secure: cookie.secure().unwrap_or(false),
            http_only: cookie.http_only().unwrap_or(false),
        })
        .collect()
}

/// 只保留窗口期间变化过、或书源 jar 原先没有的 Cookie，避免旧会话覆盖新会话。
pub fn filter_window_cookie_updates(
    current: Vec<CookieRecord>,
    window_before: &[CookieRecord],
    jar_before: &[CookieRecord],
) -> Vec<CookieRecord> {
    use std::collections::HashMap;
    let key = |cookie: &CookieRecord| {
        let path = if cookie.path.starts_with('/') { cookie.path.clone() } else { "/".to_string() };
        let raw_domain = cookie.domain.trim().to_ascii_lowercase();
        let host_only = !raw_domain.starts_with('.');
        (
            cookie.name.clone(),
            path,
            raw_domain.trim_start_matches('.').to_string(),
            host_only,
        )
    };
    let before: HashMap<_, &str> = window_before
        .iter()
        .map(|cookie| (key(cookie), cookie.value.as_str()))
        .collect();
    let in_jar: HashMap<_, &str> = jar_before
        .iter()
        .map(|cookie| {
            let path = if cookie.path.starts_with('/') {
                cookie.path.clone()
            } else {
                "/".to_string()
            };
            ((cookie.name.clone(), path), cookie.value.as_str())
        })
        .collect();
    current
        .into_iter()
        .filter(|cookie| {
            let key = key(cookie);
            match before.get(&key) {
                Some(previous) if *previous == cookie.value.as_str() => {
                    // 值没变：只在 jar 原先没有该项时补录（按名字+路径跨子域匹配）。
                    !in_jar.contains_key(&(cookie.name.clone(), key.1.clone()))
                }
                _ => true,
            }
        })
        .collect()
}

/// 把书源 jar 里现有的 Cookie 注入窗口（对应 legado 的 `AppCookieManager.applyToWebView`）。
/// 注入前需先设置窗口 UA，因为 Cloudflare 的 `cf_clearance` 绑定 UA。
pub fn write_into_window(
    window: &tauri::WebviewWindow,
    cookies: &[CookieRecord],
) -> anyhow::Result<usize> {
    let mut written = 0;
    for record in cookies {
        if record.name.is_empty() || record.name.chars().any(char::is_control) {
            continue;
        }
        if record.value.chars().any(char::is_control) {
            continue;
        }
        let Some(domain) = window_cookie_domain(&record.domain) else {
            continue;
        };
        let mut builder = tauri::webview::Cookie::build((record.name.clone(), record.value.clone()))
            .path(if record.path.starts_with('/') { record.path.clone() } else { "/".to_string() })
            // 保留前导点：WebView2 中 `.example.com`（域级）与 `www.example.com`（host-only）作用域不同。
            .domain(domain);
        if record.secure {
            builder = builder.secure(true);
        }
        if record.http_only {
            builder = builder.http_only(true);
        }
        if window.set_cookie(builder.build()).is_ok() {
            written += 1;
        }
    }
    Ok(written)
}

fn window_cookie_domain(domain: &str) -> Option<String> {
    let trimmed = domain.trim().trim_end_matches('.');
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// 读取关闭验证窗口所需的页面状态，同时检查是否仍停留在挑战页。
pub fn read_window_state_async(
    window: &tauri::WebviewWindow,
    done: impl FnOnce(WindowPageState) + Send + 'static,
) -> anyhow::Result<()> {
    let script = format!(
        "{CHALLENGE_DETECTION_JS}\n{}",
        r#"(function () {
  try {
    var out = {};
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key === null) continue;
      out[key] = localStorage.getItem(key);
    }
    var state = __readerChallengeState(true);
    var html = document.documentElement
      ? document.documentElement.outerHTML
      : ((document.body || {}).outerHTML || '');
    return JSON.stringify({
      resolved: !state.failed,
      storage: out,
      challenge: state.challenge,
      ready: state.ready,
      html: html
    });
  } catch (e) {
    return JSON.stringify({ resolved: false, storage: {}, challenge: true, ready: false, html: '' });
  }
})()"#
    );

    // eval_with_callback 可能重复回调，取走 done 后忽略后续调用。
    let done = std::sync::Mutex::new(Some(done));
    window
        .eval_with_callback(&script, move |raw| {
            let Some(done) = done.lock().unwrap_or_else(|e| e.into_inner()).take() else {
                return;
            };
            // wry 返回 JSON 字符串，脚本内部也返回 JSON.stringify，需要解两层。
            let decoded: String = serde_json::from_str(&raw).unwrap_or_default();
            let parsed: serde_json::Value =
                serde_json::from_str(&decoded).unwrap_or_else(|_| serde_json::json!({}));
            let storage = parsed
                .get("storage")
                .and_then(serde_json::Value::as_object)
                .map(|object| {
                    object
                        .iter()
                        .filter_map(|(key, value)| match value {
                            serde_json::Value::String(text) => Some((key.clone(), text.clone())),
                            serde_json::Value::Null => None,
                            other => Some((key.clone(), other.to_string())),
                        })
                        .collect()
                })
                .unwrap_or_default();
            done(WindowPageState {
                storage,
                resolved: parsed
                    .get("resolved")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
                ready: parsed
                    .get("ready")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
                challenge: parsed
                    .get("challenge")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(true),
                html: parsed
                    .get("html")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            });
        })
        .map_err(|err| anyhow::anyhow!("读取页面状态失败: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_cookie_domain_preserves_domain_cookie_scope() {
        assert_eq!(window_cookie_domain(".example.com").as_deref(), Some(".example.com"));
        assert_eq!(window_cookie_domain("www.example.com").as_deref(), Some("www.example.com"));
        assert_eq!(window_cookie_domain("   ").as_deref(), None);
    }
}