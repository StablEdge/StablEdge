//! [`super`]（macOS Firefox 经辅助功能读页面，保护清单 §92）的单测。
use super::*;

#[test]
fn maps_firefox_channels_by_bundle_id() {
    assert_eq!(firefox_product("org.mozilla.firefox"), Some("Firefox"));
    assert_eq!(
        firefox_product("org.mozilla.nightly"),
        Some("Firefox Nightly")
    );
    assert_eq!(firefox_product("com.apple.Safari"), None);
    // Firefox 不能进 AppleScript 方言表（授权向导会按方言表去要自动化授权）。
    for (bundle, _) in FIREFOX_BUNDLES {
        assert!(super::super::macos::dialect_for_bundle(bundle).is_none());
    }
}

#[test]
fn cleans_firefox_title_suffixes() {
    assert_eq!(clean_title("Rust 文档 — Mozilla Firefox"), "Rust 文档");
    assert_eq!(clean_title("A - B — Firefox Nightly"), "A - B");
    assert_eq!(
        clean_title("登录 — Mozilla Firefox Private Browsing"),
        "登录"
    );
    assert_eq!(clean_title("Just a title"), "Just a title");
    assert_eq!(clean_title("Foo - Bar"), "Foo - Bar");
    assert_eq!(clean_title("Mozilla Firefox"), "");
}

#[test]
fn picks_urlbar_before_fallbacks() {
    let hits = AddressHits {
        urlbar: Some("example.com/a".into()),
        text_field: Some("other.example".into()),
        web_area: Some("https://web.example/".into()),
    };
    assert_eq!(pick_url(&hits).as_deref(), Some("https://example.com/a"));

    // 地址栏里是搜索词（用户正在输入）：退到网页区域。
    let hits = AddressHits {
        urlbar: Some("how to cook rice".into()),
        text_field: None,
        web_area: Some("https://web.example/".into()),
    };
    assert_eq!(pick_url(&hits).as_deref(), Some("https://web.example/"));

    // 浏览器自身界面文档不算用户页面。
    let hits = AddressHits {
        urlbar: None,
        text_field: None,
        web_area: Some("chrome://browser/content/browser.xhtml".into()),
    };
    assert_eq!(pick_url(&hits), None);
    assert_eq!(pick_url(&AddressHits::default()), None);
}

#[test]
fn content_url_filter() {
    assert!(is_content_url("https://example.com"));
    assert!(is_content_url("about:blank"));
    assert!(!is_content_url("chrome://browser/content/browser.xhtml"));
    assert!(!is_content_url("  "));
}

/// 手动实测用：需要 Firefox 开着窗口，且宿主进程已获辅助功能权限。
/// `cargo test --lib -- --ignored --nocapture firefox_probe`
#[test]
#[ignore = "需要本机开着 Firefox 窗口与辅助功能权限"]
fn firefox_probe() {
    match locate_any() {
        Ok(Located::Firefox(ff)) => println!("{:?}", read_page(&ff)),
        Ok(Located::Script(d, _)) => println!("located non-firefox browser: {}", d.product),
        Err(e) => println!("locate failed: {e}"),
    }
}
