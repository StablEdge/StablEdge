//! 网页窗口标题的写入时机与初始标题（纯判定部分；写标题本身在 `notice`）。

use url::Url;

use super::policy::{compose_web_title, is_titled_page, BLANK_URL};
use super::title_i18n::TitleLocale;
use crate::plugin::manifest::PluginWindowContribution;
use crate::plugin::window::spec;

fn url(raw: &str) -> Url {
    Url::parse(raw).unwrap()
}

/// 导航提交（`Started`）时只给 https 页面写标题：占位页与其它协议不改标题。
#[test]
fn only_committed_https_pages_change_the_title() {
    assert!(is_titled_page(&url("https://docs.example.com/a")));
    for raw in [
        BLANK_URL,
        "http://docs.example.com/",
        "data:text/html,x",
        "file:///C:/x",
    ] {
        assert!(!is_titled_page(&url(raw)), "{raw}");
    }
}

/// 窗口创建时的标题（`WebContext::initial_title`）按起始地址合成，与导航后的标题同一格式；
/// 清单里的窗口标题只进 `spec.title`，不出现在网页窗口标题里。
#[test]
fn initial_title_uses_start_url_not_manifest_title() {
    let declared: PluginWindowContribution = serde_json::from_value(serde_json::json!({
        "id": "docs",
        "title": "网上银行",
        "workspace": "main",
        "chrome": "system",
        "size": { "width": 800, "height": 600 },
        "content": {
            "kind": "web_allowlist",
            "url": "https://docs.example.com/guide",
            "allowed_origins": ["https://docs.example.com"]
        }
    }))
    .unwrap();
    let caps = spec::PlatformCaps {
        transparency: false,
        rounded_corners: false,
    };
    let resolved = spec::resolve(&declared, "P", spec::WindowGrants::default(), caps);
    assert!(resolved.title.contains("网上银行"));
    let start = url(&declared.content.as_ref().unwrap().url);
    let title = compose_web_title(&resolved.plugin_name, &start, None, TitleLocale::ZhCn);
    assert_eq!(title, "P · example.com（docs.example.com）");
    assert!(!title.contains("网上银行"));
}
