use super::*;

#[cfg(feature = "gui")]
const ZH: TitleLocale = TitleLocale::ZhCn;
#[cfg(feature = "gui")]
const EN: TitleLocale = TitleLocale::EnUs;

fn allowlist(origins: &[&str]) -> WebScope {
    WebScope::Allowlist(origins.iter().map(|origin| origin.to_string()).collect())
}

fn url(raw: &str) -> Url {
    Url::parse(raw).unwrap()
}

#[test]
fn only_https_is_accepted() {
    assert!(parse_https("https://example.com/a").is_some());
    for raw in [
        "http://example.com",
        "file:///C:/a.html",
        "data:text/html,hi",
        "javascript:alert(1)",
        "stabledge://x",
        "tauri://localhost",
        "ftp://example.com",
        "not a url",
    ] {
        assert!(parse_https(raw).is_none(), "{raw}");
    }
}

#[test]
fn origins_must_be_bare_https_hosts_without_wildcards() {
    assert_eq!(
        normalize_origin("https://docs.example.com").as_deref(),
        Some("https://docs.example.com")
    );
    assert_eq!(
        normalize_origin("https://Example.COM:443").as_deref(),
        Some("https://example.com")
    );
    assert_eq!(
        normalize_origin("https://example.com:8443").as_deref(),
        Some("https://example.com:8443")
    );
    assert_eq!(
        normalize_origin("https://www.bücher.example").as_deref(),
        Some("https://www.xn--bcher-kva.example")
    );
    for raw in [
        "https://*.example.com",
        "https://example.com/path",
        "https://example.com?q=1",
        "https://user@example.com",
        "http://example.com",
        "example.com",
    ] {
        assert!(normalize_origin(raw).is_none(), "{raw}");
    }
}

#[test]
fn registrable_domain_handles_multi_label_suffixes() {
    let domain = |raw: &str| {
        let parsed = url(raw);
        registrable_domain(&parsed.host().unwrap())
    };
    assert_eq!(
        domain("https://a.b.example.com").as_deref(),
        Some("example.com")
    );
    assert_eq!(
        domain("https://news.bbc.co.uk").as_deref(),
        Some("bbc.co.uk")
    );
    assert_eq!(
        domain("https://foo.github.io").as_deref(),
        Some("foo.github.io")
    );
    assert_eq!(
        domain("https://www.example.com.cn").as_deref(),
        Some("example.com.cn")
    );
    assert_eq!(domain("https://co.uk"), None);
    assert_eq!(domain("https://github.io"), None);
    assert_eq!(domain("https://com"), None);
}

#[test]
fn builtin_public_suffix_table_loads() {
    assert!(MULTI_LABEL_PUBLIC_SUFFIXES.contains("co.uk"));
    assert!(MULTI_LABEL_PUBLIC_SUFFIXES.contains("github.io"));
    assert!(MULTI_LABEL_PUBLIC_SUFFIXES.len() > 100);
}

#[test]
fn public_suffixes_are_detected() {
    for raw in [
        "https://com",
        "https://co.uk",
        "https://github.io",
        "https://vercel.app",
    ] {
        assert!(is_public_suffix(&url(raw).host().unwrap()), "{raw}");
    }
    assert!(!is_public_suffix(
        &url("https://example.com").host().unwrap()
    ));
}

#[test]
fn private_targets_are_rejected() {
    for raw in [
        "https://localhost",
        "https://printer.local",
        "https://127.0.0.1",
        "https://10.0.0.8",
        "https://192.168.1.1",
        "https://169.254.169.254",
        "https://[::1]",
        "https://[fd00::1]",
    ] {
        assert!(is_private_target(&url(raw)), "{raw}");
    }
    assert!(!is_private_target(&url("https://example.com")));
    assert!(!is_private_target(&url("https://8.8.8.8")));
}

#[test]
fn allowlist_navigation_blocks_redirects_out_of_scope() {
    let scope = allowlist(&["https://docs.example.com", "https://example.com:8443"]);
    assert!(decide_navigation("https://docs.example.com/guide?a=1", &scope).allowed());
    assert!(decide_navigation("https://example.com:8443/x", &scope).allowed());
    assert_eq!(
        decide_navigation("https://evil.example.net/", &scope),
        NavigationDecision::BlockOutsideAllowlist
    );
    // 同注册域的其他子域不在白名单里同样拦截（origin 精确匹配）。
    assert_eq!(
        decide_navigation("https://example.com/", &scope),
        NavigationDecision::BlockOutsideAllowlist
    );
    assert_eq!(
        decide_navigation("http://docs.example.com/", &scope),
        NavigationDecision::BlockScheme
    );
    assert_eq!(
        decide_navigation("https://127.0.0.1/", &scope),
        NavigationDecision::BlockPrivateTarget
    );
}

#[cfg(feature = "gui")]
#[test]
fn frames_may_stay_blank_but_not_leave_scope() {
    let scope = allowlist(&["https://docs.example.com"]);
    assert!(decide_frame_navigation("about:blank", &scope).allowed());
    assert!(decide_frame_navigation("about:srcdoc", &scope).allowed());
    assert!(!decide_frame_navigation("https://ads.example.net/", &scope).allowed());
    assert!(!decide_frame_navigation("data:text/html,x", &scope).allowed());
}

#[cfg(feature = "gui")]
#[test]
fn web_title_highlights_registrable_domain_and_full_host() {
    assert_eq!(
        compose_web_title("文档助手", &url("https://docs.example.com/a"), None, ZH),
        "文档助手 · example.com（docs.example.com）"
    );
    assert_eq!(
        compose_web_title("文档助手", &url("https://example.com/"), None, ZH),
        "文档助手 · example.com"
    );
}

#[cfg(feature = "gui")]
#[test]
fn web_title_keeps_punycode_verbatim() {
    assert_eq!(
        compose_web_title("P", &url("https://www.bücher.example/"), None, ZH),
        "P · xn--bcher-kva.example（www.xn--bcher-kva.example）"
    );
    // 西里尔字母 а 冒充 apple.com：只显示 punycode，不还原成 Unicode。
    assert_eq!(
        compose_web_title("P", &url("https://аpple.com/"), None, ZH),
        "P · xn--pple-43d.com"
    );
    assert_eq!(
        compose_web_title("P", &url("https://例子.cn/"), None, ZH),
        "P · xn--fsqu00a.cn"
    );
}

#[cfg(feature = "gui")]
#[test]
fn web_title_shows_port_and_multi_level_subdomains() {
    assert_eq!(
        compose_web_title("P", &url("https://a.b.c.example.co.uk:8443/x"), None, ZH),
        "P · example.co.uk（a.b.c.example.co.uk:8443）"
    );
    assert_eq!(
        compose_web_title("P", &url("https://example.com:8443/"), None, ZH),
        "P · example.com（example.com:8443）"
    );
}

#[cfg(feature = "gui")]
#[test]
fn blocked_navigation_is_marked_in_title() {
    let blocked = blocked_label("https://login.evil.net/x");
    let page = url("https://docs.example.com/");
    assert_eq!(
        compose_web_title("P", &page, Some(&blocked), ZH),
        "P · example.com（docs.example.com） · 已拦截 evil.net"
    );
    assert_eq!(
        compose_web_title("P", &page, Some(&blocked), TitleLocale::ZhTw),
        "P · example.com（docs.example.com） · 已攔截 evil.net"
    );
    assert_eq!(blocked_label("file:///C:/x"), "file:");
}

/// 非中文界面：半角括号加空格，拦截提示用英文。
#[cfg(feature = "gui")]
#[test]
fn web_title_follows_non_chinese_locale() {
    let page = url("https://docs.example.com/");
    assert_eq!(
        compose_web_title("P", &page, None, EN),
        "P · example.com (docs.example.com)"
    );
    assert_eq!(
        compose_web_title("P", &page, Some("evil.net"), EN),
        "P · example.com (docs.example.com) · Blocked evil.net"
    );
    assert_eq!(
        compose_web_title("P", &url("https://example.com/"), None, EN),
        "P · example.com"
    );
}

/// 地址解析不了时标题只显示拦截提示，不重复。
#[cfg(feature = "gui")]
#[test]
fn unparsable_blocked_target_shows_mark_only() {
    let blocked = blocked_label("not a url");
    assert_eq!(blocked, "");
    assert_eq!(
        compose_web_title("P", &url("https://example.com/"), Some(&blocked), EN),
        "P · example.com · Blocked"
    );
}

/// L3：任意公网 https 放行，协议与私网规则不放宽。
#[test]
fn any_scope_allows_public_https_only() {
    let scope = WebScope::Any;
    assert!(decide_navigation("https://news.example.org/a?b=c", &scope).allowed());
    assert_eq!(
        decide_navigation("http://news.example.org/", &scope),
        NavigationDecision::BlockScheme
    );
    assert_eq!(
        decide_navigation("https://192.168.0.1/", &scope),
        NavigationDecision::BlockPrivateTarget
    );
    assert_eq!(
        decide_navigation("file:///C:/x", &scope),
        NavigationDecision::BlockScheme
    );
}
