//! 静态策略文件（StablEdge Me）的判断与常量核对。

use serde_json::{json, Value};

use super::super::CONSTANTS_SOURCE;
use super::*;

const PAGE: &str = "https://github.com/stabledge/stabledge/releases/latest";

fn terminal(file: &Value, current: &str, local: Option<&str>) -> Option<UpdateNotice> {
    notice_for(file, Channel::Terminal, current, local, PAGE)
}

#[test]
fn terminal_hosts_only_read_the_terminal_section() {
    let file = json!({"schema": 1, "latest_version": "0.5.0", "min_version": "0.5.0"});
    assert_eq!(terminal(&file, "0.4.6", Some(TARGET_WINDOWS_X64)), None);
    let gui = notice_for(&file, Channel::Gui, "0.4.6", None, PAGE).expect("gui notice");
    assert_eq!(gui.latest_version, "0.5.0");
    assert!(gui.force_update);
}

#[test]
fn newer_terminal_version_is_offered_and_forced_only_below_the_floor() {
    let file = json!({
        "latest_version": "0.6.0",
        "terminal": {"latest_version": "v0.5.1", "min_version": "0.4.5"}
    });
    let notice = terminal(&file, "0.4.6", Some(TARGET_WINDOWS_X64)).expect("notice");
    assert_eq!(notice.latest_version, "0.5.1");
    assert!(!notice.force_update);
    assert_eq!(notice.download_url, PAGE);
    assert_eq!(notice.without_package, None);
    let forced = terminal(&file, "0.4.4", Some(TARGET_WINDOWS_X64)).expect("forced");
    assert!(forced.force_update);
    for current in ["0.5.1", "0.5.2", "0.5.1+build.7"] {
        assert_eq!(
            terminal(&file, current, Some(TARGET_WINDOWS_X64)),
            None,
            "{current}"
        );
    }
}

#[test]
fn targets_hold_back_platforms_whose_package_is_not_up_yet() {
    let file =
        |targets: Value| json!({"terminal": {"latest_version": "0.5.0", "targets": targets}});
    let listed = file(json!([TARGET_LINUX_DEB, TARGET_WINDOWS_X64]));
    assert!(terminal(&listed, "0.4.6", Some(TARGET_WINDOWS_X64)).is_some());
    assert!(terminal(&listed, "0.4.6", Some(TARGET_LINUX_RPM)).is_none());
    assert!(terminal(&listed, "0.4.6", None).is_none());
    assert!(terminal(
        &file(json!("windows-x64")),
        "0.4.6",
        Some(TARGET_WINDOWS_X64)
    )
    .is_none());
    // 没有 `targets`（或为 null）按全都有。
    assert!(terminal(&file(Value::Null), "0.4.6", None).is_some());
}

#[test]
fn bad_versions_mean_no_notice() {
    for latest in [json!("latest"), json!(5), json!("0.5"), Value::Null] {
        let file = json!({"terminal": {"latest_version": latest}});
        assert_eq!(terminal(&file, "0.4.6", Some(TARGET_WINDOWS_X64)), None);
    }
    let file = json!({"terminal": {"latest_version": "0.5.0", "min_version": "soon"}});
    let notice = terminal(&file, "0.4.6", Some(TARGET_WINDOWS_X64)).expect("notice");
    assert!(!notice.force_update);
}

#[test]
fn download_page_needs_https_on_an_allowed_host() {
    let with = |url: &str| {
        let file = json!({"download_site_url": url, "terminal": {"latest_version": "0.5.0"}});
        terminal(&file, "0.4.6", None).expect("notice").download_url
    };
    let allowed = "https://github.com/stabledge/stabledge/releases/tag/v0.5.0";
    assert_eq!(with(allowed), allowed);
    assert_eq!(
        with("https://WWW.stabledge.cn/me"),
        "https://WWW.stabledge.cn/me"
    );
    for rejected in [
        // 团队版域名不在 Me 的下载白名单里（对齐稿 §4.2）。
        "https://stabledge.com/me",
        "https://www.stabledge.com/me",
        "http://github.com/x",
        "https://evil.example/x",
        "https://github.com:8443/x",
        "https://user:pw@github.com/x",
        "github.com/x",
    ] {
        assert_eq!(with(rejected), PAGE, "{rejected}");
    }
}

#[test]
fn constants_match_the_gui_build() {
    let urls = policy_urls();
    assert!(!urls.is_empty());
    for url in &urls {
        assert!(url.starts_with(HTTPS_PREFIX), "{url}");
        assert!(url.ends_with("/update-policy.json"), "{url}");
    }
    if POLICY_URL_OVERRIDE.is_none() {
        assert_eq!(
            urls,
            [
                "https://github.com/stabledge/stabledge/releases/latest/download/update-policy.json",
                "https://stabledge.cn/me/update-policy.json",
            ]
        );
    }
    assert!(CONSTANTS_SOURCE.contains(&format!(
        "STATIC_POLICY_MAX_BYTES = {} * 1024;",
        MAX_BYTES / 1024
    )));
    assert!(CONSTANTS_SOURCE.contains(&format!("STATIC_POLICY_MAX_REDIRECTS = {MAX_REDIRECTS};")));
    let millis = TIMEOUT.as_millis();
    assert!(CONSTANTS_SOURCE.contains(&format!(
        "STATIC_POLICY_TIMEOUT_MS = {}_{:03};",
        millis / 1000,
        millis % 1000
    )));
    let start = CONSTANTS_SOURCE
        .find("STATIC_POLICY_DOWNLOAD_HOSTS")
        .expect("hosts constant");
    let block = &CONSTANTS_SOURCE[start..];
    let block = &block[block.find('[').expect("[")..block.find("];").expect("];")];
    let hosts: Vec<&str> = block.split('"').skip(1).step_by(2).collect();
    assert_eq!(hosts, DOWNLOAD_HOSTS);
}

#[test]
fn windows_x64_hosts_know_their_target() {
    if cfg!(all(windows, target_arch = "x86_64")) {
        assert_eq!(local_terminal_target(), Some(TARGET_WINDOWS_X64));
    }
}
