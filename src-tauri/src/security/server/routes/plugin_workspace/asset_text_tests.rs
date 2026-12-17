//! 插件平台 #9：Blob 回吐路由按 UTF-8 文本回吐 Markdown 与 CSV。
//! 另：plugin UI 端口发出的 CSP 在 `'self'` 旁边写明本端口的源（0.4.6-2 WebKitGTK 实测）。

use super::static_blob_content_type;
use super::PLUGIN_CSP;
use crate::security::server::plugin_ui::csp_with_origin;

#[test]
fn blob_content_type_serves_markdown_and_csv_as_utf8_text() {
    assert_eq!(
        static_blob_content_type("text/markdown"),
        Some("text/markdown; charset=utf-8")
    );
    assert_eq!(
        static_blob_content_type("text/csv"),
        Some("text/csv; charset=utf-8")
    );
}

/// 用到 `'self'` 的指令都写明本端口的源（WebKitGTK 的 sandbox iframe 要它）；不多放别的：
/// 没有 `http:` 整类、没有端口通配，`'none'` 的指令不动。
#[test]
fn plugin_csp_spells_out_the_port_origin_next_to_self() {
    let csp = csp_with_origin(PLUGIN_CSP, 47123);
    let origin = "http://127.0.0.1:47123";
    let directive = |name: &str| {
        csp.split(';')
            .map(str::trim)
            .find(|d| d.split(' ').next() == Some(name))
            .unwrap_or_else(|| panic!("{name} must be explicit: {csp}"))
            .to_owned()
    };
    for name in [
        "script-src",
        "style-src",
        "img-src",
        "font-src",
        "connect-src",
        "media-src",
    ] {
        assert!(
            directive(name).contains(&format!("'self' {origin}")),
            "{name}"
        );
    }
    assert_eq!(
        directive("connect-src"),
        format!("connect-src 'self' {origin}")
    );
    assert_eq!(directive("frame-src"), "frame-src 'none'");
    assert!(!csp.split([' ', ';']).any(|token| token == "http:"));
    assert!(!csp.contains(":*"));
}
