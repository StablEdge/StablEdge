//! 浏览器标签 ↔ 预览协议导航衔接的纯函数回归（P8）。

use super::nav_tests::restricted_guard;
use super::preview_nav::{
    admit_direct_preview_url, decide_navigation, mark_covers_for_test, string_for_frontend,
    tab_uses_preview, url_for_frontend, NavDecision,
};
use super::preview_protocol::{is_preview_url, upgrade_file_url};
use super::reload::should_force_reload;
use crate::security::FileSecurityGuard;
use std::path::PathBuf;
use std::time::Duration;
use url::Url;

const USER_TAB: &str = "1f2e3d";
const AGENT_TAB: &str = "agent-thread-1";

struct Fx {
    _tmp: tempfile::TempDir,
    workspace: PathBuf,
    guard: FileSecurityGuard,
}

fn fx() -> Fx {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = tmp.path().join("ws");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("index.html"), "<h1>x</h1>").unwrap();
    std::fs::write(workspace.join("b.html"), "<h1>b</h1>").unwrap();
    let guard = restricted_guard(&tmp.path().join("user"), &workspace);
    Fx {
        _tmp: tmp,
        workspace,
        guard,
    }
}

fn file_url(fx: &Fx, name: &str) -> Url {
    Url::from_file_path(fx.workspace.join(name)).unwrap()
}

fn never_upgrade(_: &Url) -> Result<Url, String> {
    Err("not expected".into())
}

#[test]
fn agent_tabs_do_not_use_preview() {
    assert!(tab_uses_preview(USER_TAB));
    assert!(!tab_uses_preview(AGENT_TAB));
}

#[test]
fn in_page_file_navigation_redirects_to_preview_for_user_tabs() {
    let fx = fx();
    let target = file_url(&fx, "b.html");
    let upgraded = upgrade_file_url(&fx.guard, &target).unwrap();
    let decision = decide_navigation(
        &target,
        true,
        None,
        false,
        |f| upgrade_file_url(&fx.guard, f),
        |_| true,
    );
    assert_eq!(decision, NavDecision::Redirect(upgraded));
    // 越界 / 守卫忙：升级失败即取消。
    let denied = decide_navigation(&target, true, None, false, never_upgrade, |_| true);
    assert_eq!(denied, NavDecision::Deny);
}

#[test]
fn agent_tabs_keep_plain_file_scope_check() {
    let fx = fx();
    let target = file_url(&fx, "b.html");
    assert_eq!(
        decide_navigation(&target, false, None, false, never_upgrade, |_| true),
        NavDecision::Allow
    );
    assert_eq!(
        decide_navigation(&target, false, None, false, never_upgrade, |_| false),
        NavDecision::Deny
    );
}

#[test]
fn preview_navigation_requires_registered_root_and_host_or_preview_origin() {
    let fx = fx();
    let page = upgrade_file_url(&fx.guard, &file_url(&fx, "index.html")).unwrap();
    let next = upgrade_file_url(&fx.guard, &file_url(&fx, "b.html")).unwrap();
    let remote = Url::parse("https://example.com/").unwrap();
    let decide = |target: &Url, uses: bool, current: Option<&Url>, marked: bool| {
        decide_navigation(target, uses, current, marked, never_upgrade, |_| true)
    };
    // 预览页内跳转、宿主发起的导航放行。
    assert_eq!(decide(&next, true, Some(&page), false), NavDecision::Allow);
    assert_eq!(decide(&next, true, None, true), NavDecision::Allow);
    // 远端页面把标签顶层导航到本地预览：拒绝。
    assert_eq!(decide(&next, true, Some(&remote), false), NavDecision::Deny);
    assert_eq!(decide(&next, true, None, false), NavDecision::Deny);
    // Agent 标签一律不进预览。
    assert_eq!(decide(&next, false, Some(&page), true), NavDecision::Deny);
    // 未登记 root：拒绝。
    let mut unknown = page.clone();
    unknown.set_path("/0123456789abcdef/index.html");
    assert_eq!(decide(&unknown, true, Some(&page), true), NavDecision::Deny);
    // 远端目标不受影响。
    assert_eq!(
        decide(&remote, true, Some(&page), false),
        NavDecision::Allow
    );
}

#[test]
fn hard_reload_compares_the_upgraded_url() {
    let fx = fx();
    let requested = file_url(&fx, "index.html");
    let current = upgrade_file_url(&fx.guard, &requested).unwrap();
    // 前端传 file://，WebView 停在预览 URL：必须先升级再比较，否则永远判成「不同」。
    assert!(!should_force_reload(Some(&current), &requested));
    let upgraded = upgrade_file_url(&fx.guard, &requested).unwrap();
    assert!(should_force_reload(Some(&current), &upgraded));
}

#[test]
fn direct_preview_url_needs_registered_root_and_user_tab() {
    let fx = fx();
    let page = upgrade_file_url(&fx.guard, &file_url(&fx, "index.html")).unwrap();
    assert!(admit_direct_preview_url(USER_TAB, &page));
    assert!(!admit_direct_preview_url(AGENT_TAB, &page));
    let mut unknown = page.clone();
    unknown.set_path("/fedcba9876543210/index.html");
    assert!(!admit_direct_preview_url(USER_TAB, &unknown));
}

#[test]
fn frontend_always_sees_file_urls() {
    let fx = fx();
    let mut file = file_url(&fx, "index.html");
    file.set_fragment(Some("sec-2"));
    let preview = upgrade_file_url(&fx.guard, &file).unwrap();
    assert!(is_preview_url(&preview));
    let shown = url_for_frontend("t", &preview);
    assert!(shown.starts_with("file:///"), "{shown}");
    assert!(shown.ends_with("index.html#sec-2"), "{shown}");
    assert_eq!(string_for_frontend("t", preview.to_string()), shown);
    // 非预览 URL 原样透传；未登记 root 原样发出（不发空值）。
    assert_eq!(
        url_for_frontend("t", &Url::parse("https://a.example/x").unwrap()),
        "https://a.example/x"
    );
    let mut unknown = preview.clone();
    unknown.set_path("/fedcba9876543210/index.html");
    assert_eq!(url_for_frontend("t", &unknown), unknown.to_string());
    assert_eq!(
        string_for_frontend("t", "about:blank".into()),
        "about:blank"
    );
}

#[test]
fn host_navigation_marks_expire_and_match_exact_targets() {
    let a = Url::parse("https://example.com/a").unwrap();
    let b = Url::parse("https://example.com/b").unwrap();
    let ttl = Duration::from_secs(10);
    assert!(mark_covers_for_test(
        Some(a.clone()),
        Duration::ZERO,
        &a,
        ttl
    ));
    assert!(!mark_covers_for_test(
        Some(a.clone()),
        Duration::ZERO,
        &b,
        ttl
    ));
    assert!(!mark_covers_for_test(
        Some(a.clone()),
        Duration::from_secs(11),
        &a,
        ttl
    ));
    // 后退 / 前进标记不知道目标，任意目标都算覆盖（只用一次）。
    assert!(mark_covers_for_test(None, Duration::ZERO, &b, ttl));
}
