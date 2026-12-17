//! `cookies/cdp.rs`（CookieRecord ↔ CDP 映射、按站点过滤）的单测，从 `cdp.rs` 拆出。

use super::*;

fn record(name: &str, domain: &str) -> CookieRecord {
    CookieRecord {
        name: name.into(),
        value: "SECRET-VALUE".into(),
        domain: domain.into(),
        path: "/app".into(),
        expires: Some(1_900_000_000.0),
        http_only: true,
        secure: true,
        same_site: Some("Lax".into()),
        partition_key: None,
    }
}

#[test]
fn domain_cookie_keeps_dot_domain_and_no_url() {
    let v = to_cdp_cookie(&record("sid", ".Example.com")).unwrap();
    assert_eq!(v["domain"], ".example.com");
    assert!(v.get("url").is_none());
    assert_eq!(v["path"], "/app");
    assert_eq!(v["sameSite"], "Lax");
    assert_eq!(v["expires"], 1_900_000_000.0);
}

#[test]
fn host_only_cookie_uses_url_without_domain() {
    let v = to_cdp_cookie(&record("sid", "www.example.com")).unwrap();
    assert_eq!(v["url"], "https://www.example.com/app");
    assert!(v.get("domain").is_none());
}

/// host-only Cookie 的 url scheme 跟着 `secure` 走：secure → https，否则 http
/// （一律 https 会让 Chromium 把非 secure 的 Cookie 存成 Secure，http 站点发不出去）。
#[test]
fn host_only_cookie_url_scheme_follows_secure() {
    let secure = to_cdp_cookie(&record("sid", "www.example.com")).unwrap();
    assert_eq!(secure["url"], "https://www.example.com/app");
    assert_eq!(secure["secure"], true);

    let mut c = record("sid", "intranet.example.com");
    c.secure = false;
    let insecure = to_cdp_cookie(&c).unwrap();
    assert_eq!(insecure["url"], "http://intranet.example.com/app");
    assert_eq!(insecure["secure"], false);
    assert!(insecure.get("domain").is_none());
}

/// 带 domain（非 host-only）的 Cookie 不拼 url，secure 真假都只传 `.domain`。
#[test]
fn domain_cookie_never_gets_url_regardless_of_secure() {
    for secure in [true, false] {
        let mut c = record("sid", ".Example.com");
        c.secure = secure;
        let v = to_cdp_cookie(&c).unwrap();
        assert_eq!(v["domain"], ".example.com", "secure={secure}");
        assert!(v.get("url").is_none(), "secure={secure}");
        assert_eq!(v["secure"], secure, "secure={secure}");
        assert_eq!(v["path"], "/app", "secure={secure}");
    }
}

#[test]
fn host_prefix_forces_root_path_and_url_only() {
    let v = to_cdp_cookie(&record("__Host-sid", ".example.com")).unwrap();
    assert_eq!(v["url"], "https://example.com/");
    assert_eq!(v["path"], "/");
    assert!(v.get("domain").is_none());
    let mut insecure = record("__Host-sid", "example.com");
    insecure.secure = false;
    assert!(to_cdp_cookie(&insecure).is_none());
    let mut insecure = record("__Secure-sid", ".example.com");
    insecure.secure = false;
    assert!(to_cdp_cookie(&insecure).is_none());
}

#[test]
fn partition_key_is_passed_through() {
    let mut c = record("chips", "embed.example.com");
    let key = json!({"topLevelSite": "https://top.example", "hasCrossSiteAncestor": false});
    c.partition_key = Some(key.clone());
    assert_eq!(to_cdp_cookie(&c).unwrap()["partitionKey"], key);
    c.partition_key = Some(Value::Null);
    assert!(to_cdp_cookie(&c).unwrap().get("partitionKey").is_none());
}

#[test]
fn insecure_same_site_none_falls_back_to_default() {
    let mut c = record("a", "example.com");
    c.secure = false;
    c.same_site = Some("None".into());
    assert!(to_cdp_cookie(&c).unwrap().get("sameSite").is_none());
}

#[test]
fn invalid_entries_are_counted_not_fatal() {
    let mut bad_value = record("v", "example.com");
    bad_value.value = "a;b".into();
    let batch = vec![
        record("ok", ".example.com"),
        record("", "example.com"),
        record("has space", "example.com"),
        record("nodomain", ""),
        record("port", "example.com:8080"),
        bad_value,
        record("ok2", "example.com"),
    ];
    let prepared = to_cdp_cookies(&batch);
    assert_eq!(prepared.params.len(), 2);
    assert_eq!(prepared.invalid, 5);
}

#[test]
fn parses_get_all_cookies_with_session_and_partition() {
    let result = json!({ "cookies": [
        {"name": "a", "value": "1", "domain": "example.com", "path": "/", "expires": 1.7e9,
         "session": true, "httpOnly": false, "secure": true, "sameSite": "None"},
        {"name": "b", "value": "2", "domain": ".example.com", "path": "/x", "expires": 1700000000.5,
         "httpOnly": true, "secure": false, "partitionKey": "https://top.example"},
        {"value": "nameless"}
    ]});
    let parsed = from_cdp_cookies(&result);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].expires, None);
    assert_eq!(parsed[0].same_site.as_deref(), Some("None"));
    assert_eq!(parsed[1].expires, Some(1700000000.5));
    assert_eq!(parsed[1].partition_key, Some(json!("https://top.example")));
    assert!(from_cdp_cookies(&json!({})).is_empty());
}

#[test]
fn filters_by_registrable_domain_and_subdomains() {
    let records = vec![
        record("a", ".example.com"),
        record("b", "login.example.com"),
        record("c", "www.example.com"),
        record("d", "notexample.com"),
        record("e", ".com"),
        record("f", "other.org"),
    ];
    let kept: Vec<String> = filter_for_site(records, "www.example.com")
        .into_iter()
        .map(|c| c.name)
        .collect();
    assert_eq!(kept, vec!["a", "b", "c"]);
    let uk = vec![record("x", ".shop.example.co.uk"), record("y", ".co.uk")];
    assert_eq!(filter_for_site(uk, "www.shop.example.co.uk").len(), 1);
}

#[test]
fn site_domains_are_deduplicated_and_value_free() {
    let records = vec![
        record("a", ".example.com"),
        record("b", "login.example.com"),
        record("c", "x.other.org"),
    ];
    let domains = site_domains(&records);
    assert_eq!(domains, vec!["example.com", "other.org"]);
    let summary = super::super::notes::injected(records.len(), &domains, 1, 2);
    assert!(!summary.contains("SECRET-VALUE"));
    assert!(!summary.contains("/app"), "summary must not leak paths");
}
