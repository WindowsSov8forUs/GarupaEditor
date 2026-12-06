//! The system HTTP proxy on Android. reqwest reads no system proxy there, so behind a VPN in "system proxy" mode
//! (the default network names a local proxy and direct connections go nowhere) every request timed out while the
//! webview, which does use it, worked.
//!
//! MainActivity writes the default network's proxy to <app data>/cache/system-proxy.json at start and whenever
//! the default network or its properties change; each request reads it here (re-read when the file changes), so
//! one shared client follows the proxy as networks and VPNs come and go.

use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(default)]
struct SystemProxy {
    host: String,
    port: u16,
    /// Hosts that connect directly: a name (itself and its subdomains), or a pattern with `*`.
    exclusions: Vec<String>,
    /// A proxy auto-config script the system could not turn into a host and port.
    pac: bool,
}

static FILE: OnceLock<PathBuf> = OnceLock::new();
static CURRENT: Mutex<(Option<SystemTime>, Option<SystemProxy>)> = Mutex::new((None, None));

/// Names the file MainActivity writes. Called once, at setup.
pub fn initialize(app_data: &std::path::Path) {
    let _ = FILE.set(app_data.join("cache").join("system-proxy.json"));
}

/// The client builder with the system proxy applied where the platform needs it applied by hand.
pub fn apply(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    #[cfg(target_os = "android")]
    { builder.proxy(reqwest::Proxy::custom(proxy_for)) }
    #[cfg(not(target_os = "android"))]
    { builder }
}

/// The proxy a request to `url` goes through now, or None to connect directly.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn proxy_for(url: &reqwest::Url) -> Option<reqwest::Url> {
    let proxy = current()?;
    let host = url.host_str()?;
    if proxy.host.is_empty() || proxy.port == 0 || excluded(host, &proxy.exclusions) { return None; }
    reqwest::Url::parse(&format!("http://{}:{}", proxy.host, proxy.port)).ok()
}

/// What the file says now. It is read again only when it has changed; a change is logged once.
fn current() -> Option<SystemProxy> {
    let path = FILE.get()?;
    let modified = std::fs::metadata(path).and_then(|metadata| metadata.modified()).ok();
    let mut current = CURRENT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if modified.is_none() || current.0 != modified {
        let proxy = modified.and_then(|_| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice::<SystemProxy>(&bytes).ok());
        if proxy != current.1 || current.0.is_none() != modified.is_none() {
            match &proxy {
                Some(proxy) if !proxy.host.is_empty() && proxy.port != 0 =>
                    log::info!(target: "garupa::proxy", "system proxy {}:{} exclusions={}", proxy.host, proxy.port, proxy.exclusions.len()),
                Some(proxy) if proxy.pac =>
                    log::warn!(target: "garupa::proxy", "system proxy is an auto-config script without a host; connecting directly"),
                _ => log::info!(target: "garupa::proxy", "no system proxy; connecting directly"),
            }
        }
        *current = (modified, proxy);
    }
    current.1.clone()
}

/// Whether `host` is on the exclusion list: an entry without `*` names a host and its subdomains; `*` stands
/// for any run of characters (`*zhihu.com`, `127.*`, `*.local`). Letter case is ignored.
fn excluded(host: &str, exclusions: &[String]) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    exclusions.iter().map(|entry| entry.trim().to_ascii_lowercase()).filter(|entry| !entry.is_empty()).any(|entry| {
        if entry.contains('*') { wildcard(entry.as_bytes(), host.as_bytes()) }
        else { host == entry || host.ends_with(&format!(".{entry}")) }
    })
}

fn wildcard(pattern: &[u8], text: &[u8]) -> bool {
    match pattern.split_first() {
        None => text.is_empty(),
        Some((b'*', rest)) => (0..=text.len()).any(|skip| wildcard(rest, &text[skip..])),
        Some((first, rest)) => text.first() == Some(first) && wildcard(rest, &text[1..]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exclusions_match_names_subdomains_and_wildcards() {
        let list: Vec<String> = ["*zhihu.com", "localhost", "*.local", "127.*", "10.*", "example.org"]
            .iter().map(|entry| entry.to_string()).collect();
        for host in ["zhihu.com", "www.zhihu.com", "ZHIHU.com", "localhost", "printer.local", "127.0.0.1", "10.1.2.3",
            "example.org", "api.example.org"] {
            assert!(excluded(host, &list), "{host}");
        }
        for host in ["bestdori.com", "local", "notexample.org", "110.1.2.3", "1.127.0.1", "zhihu.com.cn"] {
            assert!(!excluded(host, &list), "{host}");
        }
        assert!(!excluded("bestdori.com", &[]));
    }

    #[test]
    fn the_file_is_parsed_with_missing_fields_defaulted() {
        let proxy: SystemProxy = serde_json::from_str(r#"{"host":"127.0.0.1","port":7890,"exclusions":["localhost"]}"#).unwrap();
        assert_eq!(proxy, SystemProxy { host: "127.0.0.1".into(), port: 7890, exclusions: vec!["localhost".into()], pac: false });
        assert_eq!(serde_json::from_str::<SystemProxy>("{}").unwrap(), SystemProxy::default());
    }
}
