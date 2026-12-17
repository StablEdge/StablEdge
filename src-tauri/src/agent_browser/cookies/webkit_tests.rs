//! `soup::Cookie` 与 [`CookieRecord`] 互转的单测（不建视图；soup3 的初始化断言是空的，
//! 任何线程上都能建 `soup::Cookie`）。值一律用假值。

use super::*;

/// 2030 年前后的一个整秒时间点。
const EXPIRES: i64 = 1_900_000_000;
/// 超出 GLib 日期范围（公元 9999 年以后），秒数乘到微秒也不溢出 i64。
const OUT_OF_RANGE: f64 = 4.0e11;

fn soup_cookie(name: &str, domain: &str) -> soup::Cookie {
    soup::Cookie::new(name, "v", domain, "/", SESSION_MAX_AGE)
}

fn record(same_site: Option<&str>) -> CookieRecord {
    CookieRecord {
        name: "sid".into(),
        value: "v".into(),
        domain: ".example.com".into(),
        path: "/account".into(),
        expires: Some(EXPIRES as f64),
        http_only: true,
        secure: true,
        same_site: same_site.map(str::to_string),
        partition_key: None,
    }
}

#[test]
fn soup_domain_cookie_keeps_leading_dot_and_fields() {
    let mut cookie = soup_cookie("sid", ".example.com");
    let at = glib::DateTime::from_unix_utc(EXPIRES).unwrap();
    cookie.set_expires(&at);
    cookie.set_http_only(true);
    cookie.set_secure(true);
    cookie.set_same_site_policy(soup::SameSitePolicy::Strict);
    let got = record_from_soup(&mut cookie).unwrap();
    assert_eq!(got.name, "sid");
    assert_eq!(got.value, "v");
    assert_eq!(got.domain, ".example.com");
    assert_eq!(got.path, "/");
    assert_eq!(got.expires, Some(EXPIRES as f64));
    assert!(got.http_only);
    assert!(got.secure);
    assert_eq!(got.same_site.as_deref(), Some("Strict"));
    assert_eq!(got.partition_key, None);
}

#[test]
fn soup_host_only_session_cookie() {
    let mut cookie = soup_cookie("pref", "www.example.com");
    cookie.set_http_only(false);
    cookie.set_secure(false);
    cookie.set_same_site_policy(soup::SameSitePolicy::Lax);
    let got = record_from_soup(&mut cookie).unwrap();
    assert_eq!(got.domain, "www.example.com");
    assert_eq!(got.expires, None);
    assert!(!got.http_only);
    assert!(!got.secure);
    assert_eq!(got.same_site.as_deref(), Some("Lax"));
}

#[test]
fn soup_same_site_none_only_kept_when_secure() {
    let mut secure = soup_cookie("a", "example.com");
    secure.set_secure(true);
    secure.set_same_site_policy(soup::SameSitePolicy::None);
    let got = record_from_soup(&mut secure).unwrap();
    assert_eq!(got.same_site.as_deref(), Some("None"));

    let mut plain = soup_cookie("a", "example.com");
    plain.set_secure(false);
    plain.set_same_site_policy(soup::SameSitePolicy::None);
    assert_eq!(record_from_soup(&mut plain).unwrap().same_site, None);
}

#[test]
fn soup_cookie_without_name_or_domain_is_dropped() {
    assert_eq!(record_from_soup(&mut soup_cookie("", "example.com")), None);
    assert_eq!(record_from_soup(&mut soup_cookie("sid", "")), None);
}

#[test]
fn record_round_trips_through_soup() {
    for same_site in ["Strict", "Lax", "None"] {
        let original = record(Some(same_site));
        let mut cookie = soup_from_record(&original).unwrap();
        assert_eq!(record_from_soup(&mut cookie), Some(original));
    }
}

#[test]
fn record_same_site_is_case_insensitive() {
    let mut cookie = soup_from_record(&record(Some("strict"))).unwrap();
    assert_eq!(cookie.same_site_policy(), soup::SameSitePolicy::Strict);
    let mut lax = soup_from_record(&record(Some("LAX"))).unwrap();
    assert_eq!(lax.same_site_policy(), soup::SameSitePolicy::Lax);
}

#[test]
fn partitioned_record_is_not_converted() {
    let mut partitioned = record(Some("None"));
    partitioned.partition_key = Some(serde_json::json!({"topLevelSite": "https://example.com"}));
    assert!(soup_from_record(&partitioned).is_none());
}

#[test]
fn out_of_range_expiry_becomes_session_cookie() {
    let mut far = record(Some("Lax"));
    far.expires = Some(OUT_OF_RANGE);
    let mut cookie = soup_from_record(&far).unwrap();
    assert!(cookie.expires().is_none());
    assert_eq!(record_from_soup(&mut cookie).unwrap().expires, None);

    let mut session = record(Some("Lax"));
    session.expires = None;
    let mut cookie = soup_from_record(&session).unwrap();
    assert!(cookie.expires().is_none());
}
