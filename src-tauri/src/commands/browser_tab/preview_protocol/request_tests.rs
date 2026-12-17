//! 预览协议请求入口的纯函数回归：可用协议的 webview label、HTTP 方法、跨站来源判定。

use super::constants::PREVIEW_ORIGIN;
use super::{check_method, label_may_use_preview, request_site_allowed};
use tauri::http::header::{ORIGIN, REFERER};
use tauri::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};

#[test]
fn only_non_agent_browser_tabs_may_use_preview() {
    assert!(label_may_use_preview("browser-tab-g3-1f2e"));
    for label in [
        "main",
        "workspace-1-2",
        "plugin-window-1-1",
        "plugin-web-1-1",
        "browser-cookie-g1-x",
        "browser-clear-g1-x",
        "browser-tab-g3-agent-thread-1",
        "browser-tab-gx-1",
        "browser-tab-g-1",
        "browser-tab-g3-",
        "browser-tab-3-1",
    ] {
        assert!(!label_may_use_preview(label), "{label}");
    }
}

#[test]
fn methods_other_than_get_and_head_are_405() {
    assert_eq!(check_method(&Method::GET), Ok(false));
    assert_eq!(check_method(&Method::HEAD), Ok(true));
    for m in [Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS] {
        assert_eq!(check_method(&m), Err(StatusCode::METHOD_NOT_ALLOWED));
    }
}

fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (k, v) in pairs {
        let name = HeaderName::from_bytes(k.as_bytes()).unwrap();
        map.insert(name, HeaderValue::from_str(v).unwrap());
    }
    map
}

#[test]
fn cross_site_requests_are_rejected_with_origin_fallback() {
    let referer = format!("{PREVIEW_ORIGIN}/abc/index.html");
    let lookalike = format!("{PREVIEW_ORIGIN}.evil.example/x");
    let (site, o, r) = ("sec-fetch-site", ORIGIN.as_str(), REFERER.as_str());
    let cases: Vec<(Vec<(&str, &str)>, bool)> = vec![
        (vec![(site, "same-origin")], true),
        (vec![(site, "none")], true),
        (vec![(site, "cross-site")], false),
        (vec![(site, "same-site")], false),
        (vec![], true),
        (vec![(o, PREVIEW_ORIGIN), (r, referer.as_str())], true),
        (vec![(o, "https://evil.example")], false),
        (vec![(o, "null")], false),
        (vec![(r, "https://evil.example/x")], false),
        (vec![(r, lookalike.as_str())], false),
    ];
    for (pairs, expected) in cases {
        let allowed = request_site_allowed(&headers(&pairs));
        assert_eq!(allowed, expected, "{pairs:?}");
    }
}
