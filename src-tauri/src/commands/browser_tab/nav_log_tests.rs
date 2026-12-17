//! 诊断日志的纯逻辑单测：URL 脱敏、导航串节流、新窗口来源认领、CDP 事件解析。

use super::nav_cdp::track::{name_at_domain, DocTracker, Line};
use super::nav_log::{
    note_open_request, redact_for_log, redact_location, take_opener, Chain, Hop, DETAILED_HOPS,
    SUMMARY_EVERY,
};
use serde_json::json;
use std::time::{Duration, Instant};
use url::Url;

fn url(s: &str) -> Url {
    Url::parse(s).unwrap()
}

#[test]
fn redaction_keeps_host_path_and_param_names_only() {
    let u = url(
        "https://user:pw@passport.example.com:8443/login/sso?ticket=ST-1&service=x&ticket=2#frag",
    );
    assert_eq!(
        redact_for_log(&u),
        "https://passport.example.com:8443/login/sso?ticket&service"
    );
}

#[test]
fn redaction_shortens_long_segments_and_hides_other_schemes() {
    let long = "a".repeat(40);
    let u = url(&format!("https://h.example/{long}/x"));
    assert_eq!(redact_for_log(&u), "https://h.example/<40>/x");
    assert_eq!(
        redact_for_log(&url("data:text/html,secret")),
        "data:<opaque>"
    );
    assert_eq!(redact_for_log(&url("about:blank")), "about:<opaque>");
    assert_eq!(
        redact_for_log(&url("https://h.example")),
        "https://h.example/"
    );
}

#[test]
fn relative_location_resolves_against_request_url() {
    let base = Some("https://a.example/x/y?code=1");
    assert_eq!(
        redact_location(base, "/login?from=abc"),
        "https://a.example/login?from"
    );
    assert_eq!(
        redact_location(None, "https://b.example/p?k=v"),
        "https://b.example/p?k"
    );
    assert_eq!(redact_location(None, "/relative"), "<unparsed>");
}

#[test]
fn chain_details_first_hops_then_summarizes() {
    let mut chain = Chain::default();
    let start = Instant::now();
    let mut details = 0;
    let mut summaries = Vec::new();
    for i in 0..(SUMMARY_EVERY * 2) {
        let host = if i % 2 == 0 {
            "passport.example"
        } else {
            "api.example"
        };
        match chain.step(start + Duration::from_millis(u64::from(i) * 100), host) {
            Hop::Detail { hop, repeat_host } => {
                details += 1;
                assert_eq!(repeat_host, hop > 2);
            }
            Hop::Summary { hop, hosts } => summaries.push((hop, hosts)),
            Hop::Skip => {}
        }
    }
    assert_eq!(details, DETAILED_HOPS);
    assert_eq!(summaries, vec![(SUMMARY_EVERY, 2), (SUMMARY_EVERY * 2, 2)]);
}

#[test]
fn chain_restarts_after_a_quiet_gap() {
    let mut chain = Chain::default();
    let start = Instant::now();
    assert!(matches!(chain.step(start, "a"), Hop::Detail { hop: 1, .. }));
    assert!(matches!(
        chain.step(start, "a"),
        Hop::Detail {
            hop: 2,
            repeat_host: true
        }
    ));
    let later = start + Duration::from_secs(30);
    let fresh = chain.step(later, "a");
    assert_eq!(
        fresh,
        Hop::Detail {
            hop: 1,
            repeat_host: false
        }
    );
}

#[test]
fn opener_is_claimed_once_by_url() {
    let target = "https://open-test.example/page?x=1#top";
    note_open_request(target, "tab-src", "id-work");
    let claimed = take_opener(&url("https://open-test.example/page?x=1"));
    assert_eq!(
        claimed,
        Some(("tab-src".to_string(), "id-work".to_string()))
    );
    assert_eq!(
        take_opener(&url("https://open-test.example/page?x=1")),
        None
    );
    assert_eq!(take_opener(&url("https://never-opened.example/")), None);
}

#[test]
fn set_cookie_lines_give_name_and_domain_only() {
    assert_eq!(
        name_at_domain("SID=secret; Domain=.Example.com; Path=/"),
        "SID@.example.com"
    );
    assert_eq!(name_at_domain("token=abc; HttpOnly"), "token@host");
}

fn tracker_with_main() -> DocTracker {
    let mut tracker = DocTracker::default();
    tracker.set_main_frame("F1");
    tracker
}

#[test]
fn document_redirect_and_response_are_reported_without_values() {
    let mut t = tracker_with_main();
    let first = json!({"requestId": "R1", "type": "Document", "frameId": "F1",
        "request": {"url": "https://a.example/start?ticket=SECRET"}});
    assert_eq!(t.handle("Network.requestWillBeSent", &first), None);
    let response = json!({"requestId": "R1", "statusCode": 302,
        "headers": {"Location": "https://b.example/cb?code=SECRET",
            "set-cookie": "sid=VALUE1; Domain=a.example\nlang=zh"},
        "blockedCookies": [{"blockedReasons": ["SameSiteLax"], "cookieLine": "x=VALUE2",
            "cookie": {"name": "x", "domain": "a.example"}}]});
    let line = t
        .handle("Network.responseReceivedExtraInfo", &response)
        .unwrap();
    assert_eq!(
        line,
        Line::Response {
            main: Some(true),
            status: 302,
            url: "https://a.example/start?ticket".into(),
            location: Some("https://b.example/cb?code".into()),
            set_cookies: vec!["sid@a.example".into(), "lang@host".into()],
            blocked: vec!["x@a.example:SameSiteLax".into()],
        }
    );
    assert!(!format!("{line:?}").contains("VALUE") && !format!("{line:?}").contains("SECRET"));
    let second = json!({"requestId": "R1", "type": "Document", "frameId": "F1",
        "request": {"url": "https://b.example/cb?code=SECRET"},
        "redirectResponse": {"url": "https://a.example/start?ticket=SECRET", "status": 302}});
    let redirect = t.handle("Network.requestWillBeSent", &second).unwrap();
    assert_eq!(
        redirect,
        Line::Redirect {
            main: Some(true),
            status: 302,
            from: "https://a.example/start?ticket".into(),
            to: "https://b.example/cb?code".into(),
        }
    );
}

#[test]
fn request_cookies_split_sent_blocked_and_unrelated() {
    let mut t = tracker_with_main();
    let req = json!({"requestId": "R2", "type": "Document", "frameId": "SUB",
        "request": {"url": "https://p.example/login"}});
    t.handle("Network.requestWillBeSent", &req);
    let extra = json!({"requestId": "R2", "associatedCookies": [
        {"blockedReasons": [], "cookie": {"name": "sid", "domain": ".p.example", "value": "V"}},
        {"blockedReasons": ["SameSiteStrict"], "cookie": {"name": "csrf", "domain": "p.example"}},
        {"blockedReasons": ["DomainMismatch"], "cookie": {"name": "o", "domain": "q.example"}}]});
    let line = t
        .handle("Network.requestWillBeSentExtraInfo", &extra)
        .unwrap();
    assert_eq!(
        line,
        Line::RequestCookies {
            main: Some(false),
            url: "https://p.example/login".into(),
            sent: vec!["sid@.p.example".into()],
            blocked: vec!["csrf@p.example:SameSiteStrict".into()],
            unrelated: 1,
        }
    );
}

#[test]
fn non_document_requests_are_ignored() {
    let mut t = DocTracker::default();
    let req = json!({"requestId": "9.1", "type": "Script", "request": {"url": "https://a/x.js"}});
    assert_eq!(t.handle("Network.requestWillBeSent", &req), None);
    let resp = json!({"requestId": "9.1", "statusCode": 200, "headers": {}});
    assert_eq!(t.handle("Network.responseReceivedExtraInfo", &resp), None);
}
