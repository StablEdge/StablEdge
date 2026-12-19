//! 回归集中在纯函数契约；WebView 生命周期依赖真实 Tauri 运行期，由手测覆盖。

use super::codes;
use super::favicon::{
    extract_icon_hrefs, extract_manifest_href, favicon_service_candidates, rank_manifest_icon_srcs,
    sniff_image_mime,
};
use super::helpers::{
    browser_fit_zoom_script, browser_nav_intercept_script, browser_page_init_script,
    parse_allowed_url, redact_url, resolve_new_tab_url,
};
use url::Url;

#[test]
fn codes_lock_values() {
    assert_eq!(codes::OP_FAILED, "BROWSER_TAB_OP_FAILED");
}

#[test]
fn nav_intercept_script_passes_through_every_host_scheme() {
    // 其它注入脚本（脚本化下载、登录表单上报）用 window.open 给宿主发信令；
    // 拦截脚本必须把这些伪 scheme 原样放行，否则会被包成 stabledge-open 新标签请求。
    let script = browser_nav_intercept_script();
    assert!(
        !script.contains("__STABLEDGE_"),
        "placeholder left unreplaced"
    );
    for scheme in [
        crate::commands::browser_download::SCRIPTED_DOWNLOAD_SCHEME,
        crate::commands::browser_login_detect::LOGIN_DETECT_SCHEME,
    ] {
        assert!(
            script.contains(&format!("\"{scheme}:\"")),
            "host scheme {scheme} missing from HOST_SCHEMES"
        );
    }
    assert!(script.contains(&format!(
        "new URL(\"{}://tab\")",
        crate::commands::browser_open::OPEN_TAB_SCHEME
    )));
    // 只拦 target=_blank/_new 的锚点，普通链接不接管。
    assert!(script.contains("a[target='_blank'], a[target='_new']"));
}

#[test]
fn nav_intercept_script_returns_stub_window_for_new_tab_open() {
    // `const w = window.open(); w.location = url` 是常见的二次跳转写法：新标签意图必须返回
    // 能接住地址赋值的替身窗口，而不是 null（ISSUE-0053）。
    let script = browser_nav_intercept_script();
    assert!(script.contains("return pendingWindow(url);"));
    assert!(script.contains("set location(value) { go(value); }"));
    assert!(script.contains("set href(value) { go(value); }"));
    assert!(!script.contains("return requestNewTab(url);"));
}

#[test]
fn resolve_new_tab_url_unwraps_open_scheme_and_rejects_host_pseudo_schemes() {
    let wrapped =
        Url::parse("stabledge-open://tab?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1").unwrap();
    assert_eq!(
        resolve_new_tab_url(&wrapped).as_deref(),
        Some("https://example.com/a?b=1")
    );
    let plain = Url::parse("https://example.com/x").unwrap();
    assert_eq!(
        resolve_new_tab_url(&plain).as_deref(),
        Some("https://example.com/x")
    );
    // 被误包装的登录检测信令、以及站点直接 open 的未知 scheme 都不能变成新标签。
    let wrapped_login = Url::parse(
        "stabledge-open://tab?url=stabledge-login-detect%3A%2F%2Ftab%3Fdomain%3Dexample.com",
    )
    .unwrap();
    assert_eq!(resolve_new_tab_url(&wrapped_login), None);
    let raw_login = Url::parse("stabledge-login-detect://tab?domain=example.com").unwrap();
    assert_eq!(resolve_new_tab_url(&raw_login), None);
    let tauri = Url::parse("stabledge-open://tab?url=tauri%3A%2F%2Flocalhost%2F").unwrap();
    assert_eq!(resolve_new_tab_url(&tauri), None);
}

#[test]
fn fit_zoom_script_only_writes_styles_when_scaled() {
    let script = browser_fit_zoom_script(1.0);
    // 先清理上次写入，再在无需缩放时直接返回，不给第三方页面留宿主样式。
    let reset_at = script.find("reset(body);").unwrap();
    let bail_at = script
        .find("if (Math.abs(scale - 1) < 0.001) return;")
        .unwrap();
    let write_at = script.find("setProperty(\"max-width\"").unwrap();
    assert!(reset_at < bail_at && bail_at < write_at);
    assert!(!script.contains("? \"hidden\" : \"\""));
}

#[test]
fn fit_zoom_script_makes_scaled_body_border_box_without_side_margins() {
    // body 是 content-box 带左右 padding 时，100/scale % 宽会把右侧挤出分栏（D6a）。
    let script = browser_fit_zoom_script(0.5);
    let bail_at = script
        .find("if (Math.abs(scale - 1) < 0.001) return;")
        .unwrap();
    for prop in ["box-sizing", "margin-left", "margin-right"] {
        let removed = format!("node.style.removeProperty(\"{prop}\");");
        let reset_at = script.find(&removed).unwrap();
        let written = format!("body.style.setProperty(\"{prop}\", ");
        let write_at = script.find(&written).unwrap();
        assert!(reset_at < bail_at && bail_at < write_at, "{prop}");
    }
    assert!(script.contains("const BODY_BOX_SIZING = \"border-box\";"));
    assert!(script.contains("const BODY_INLINE_MARGIN = \"0\";"));
}

#[test]
fn fit_zoom_script_multiplies_user_zoom_and_page_init_carries_both_scripts() {
    // 用户 Ctrl+滚轮缩放（user_zoom）乘进 fit 系数，页内可直接重算（ISSUE-0075 / 0053）。
    let script = browser_fit_zoom_script(0.8);
    assert!(script.contains("window.__stabledgeFitRequested = 0.8;"));
    assert!(script.contains("const scale = Math.max(MIN_ZOOM, fit * user);"));
    assert!(script.contains("window.__stabledgeFit();"));
    let init = browser_page_init_script();
    assert!(init.starts_with(&browser_nav_intercept_script()));
    assert!(init.contains("window.__stabledgeUserZoom = restore();"));
}

#[test]
fn parse_allowed_url_accepts_remote_opaque_and_file_schemes() {
    for raw in [
        "http://example.com/page?q=1",
        "https://example.com",
        "data:text/html,<h1>hi</h1>",
        "about:blank",
        "file:///C:/ws/preview.html",
    ] {
        assert!(parse_allowed_url("t", raw).is_ok());
    }
}

#[test]
fn parse_allowed_url_rejects_local_app_and_unknown_schemes() {
    for raw in [
        "tauri://localhost/",
        "asset://localhost/x",
        "ftp://example.com/",
        "not a url",
    ] {
        assert!(parse_allowed_url("t", raw).is_err());
    }
}

#[test]
fn rejected_scheme_uses_op_failed_code() {
    let err = parse_allowed_url("browser_tab_create", "tauri://localhost/").unwrap_err();
    assert_eq!(err.code, codes::OP_FAILED);
    assert!(err.message.starts_with("browser_tab_create: "));
    assert!(!err.retryable);
}

#[test]
fn redact_url_drops_path_query_and_data_body() {
    let u = Url::parse("https://example.com:8443/secret/path?token=abc#frag").unwrap();
    assert_eq!(redact_url(&u), "https://example.com:8443");
    let http = Url::parse("http://host.local/page").unwrap();
    assert_eq!(redact_url(&http), "http://host.local");
    let data = Url::parse("data:text/html,<h1>secret</h1>").unwrap();
    assert_eq!(redact_url(&data), "data:<opaque>");
}

#[test]
fn favicon_service_candidates_only_embed_encoded_host() {
    assert_eq!(
        favicon_service_candidates("example.com"),
        vec![
            "https://icons.duckduckgo.com/ip3/example.com.ico".to_string(),
            "https://www.google.com/s2/favicons?domain_url=https%3A%2F%2Fexample.com&sz=64"
                .to_string(),
        ]
    );
}

#[test]
fn extract_icon_hrefs_picks_icon_links_in_order() {
    let html = r#"
        <link rel="stylesheet" href="/app.css">
        <link rel="icon" href="/favicon.svg">
        <link rel="shortcut icon" href="/favicon.ico">
        <link rel="apple-touch-icon" href="https://cdn.example.com/touch.png">
    "#;
    assert_eq!(
        extract_icon_hrefs(html),
        vec![
            "/favicon.svg".to_string(),
            "/favicon.ico".to_string(),
            "https://cdn.example.com/touch.png".to_string(),
        ]
    );
}

#[test]
fn extract_icon_hrefs_excludes_mask_icon() {
    let html = r##"
        <link rel="mask-icon" href="/safari-pinned-tab.svg" color="#000000">
        <link rel="icon" href="/favicon.png">
    "##;
    assert_eq!(extract_icon_hrefs(html), vec!["/favicon.png".to_string()]);
}

#[test]
fn extract_manifest_href_finds_manifest_link() {
    let html = r#"
        <link rel="stylesheet" href="/app.css">
        <link rel="manifest" href="/site.webmanifest">
    "#;
    assert_eq!(
        extract_manifest_href(html),
        Some("/site.webmanifest".to_string())
    );
}

#[test]
fn extract_manifest_href_none_when_absent() {
    assert_eq!(
        extract_manifest_href(r#"<link rel="icon" href="/favicon.ico">"#),
        None
    );
}

#[test]
fn rank_manifest_icon_srcs_prefers_larger_sizes() {
    let manifest = serde_json::json!({
        "icons": [
            { "src": "/icon-48.png", "sizes": "48x48" },
            { "src": "/icon-512.png", "sizes": "512x512" },
            { "src": "/icon-192.png", "sizes": "192x192" },
        ]
    });
    assert_eq!(
        rank_manifest_icon_srcs(&manifest),
        vec![
            "/icon-512.png".to_string(),
            "/icon-192.png".to_string(),
            "/icon-48.png".to_string(),
        ]
    );
}

#[test]
fn rank_manifest_icon_srcs_missing_sizes_still_included() {
    let manifest = serde_json::json!({
        "icons": [
            { "src": "/icon.svg" },
            { "src": "/icon-256.png", "sizes": "256x256" },
        ]
    });
    assert_eq!(
        rank_manifest_icon_srcs(&manifest),
        vec!["/icon-256.png".to_string(), "/icon.svg".to_string()]
    );
}

#[test]
fn rank_manifest_icon_srcs_empty_without_icons_field() {
    assert!(rank_manifest_icon_srcs(&serde_json::json!({ "name": "Example" })).is_empty());
}

#[test]
fn sniff_image_mime_detects_known_formats_and_rejects_html() {
    assert_eq!(
        sniff_image_mime(&[0x89, 0x50, 0x4E, 0x47, 0x0D]),
        Some("image/png")
    );
    assert_eq!(
        sniff_image_mime(&[0x00, 0x00, 0x01, 0x00, 0x10]),
        Some("image/x-icon")
    );
    assert_eq!(
        sniff_image_mime(br#"<?xml version="1.0"?><svg xmlns="..."></svg>"#),
        Some("image/svg+xml")
    );
    assert_eq!(
        sniff_image_mime(b"<!doctype html><html><body>404</body></html>"),
        None
    );
}

// 回归保护：macOS UA 必须保留完整 Safari 标记，否则百度/B 站等风控会判为
// 未知客户端并返回空白页/验证码（见常量注释）。
#[cfg(target_os = "macos")]
#[test]
fn macos_user_agent_carries_full_safari_tokens() {
    use super::constants::MACOS_BROWSER_USER_AGENT;
    assert!(MACOS_BROWSER_USER_AGENT.contains("AppleWebKit/605.1.15"));
    assert!(MACOS_BROWSER_USER_AGENT.contains("Version/"));
    assert!(MACOS_BROWSER_USER_AGENT.ends_with("Safari/605.1.15"));
}
