use serde_json::{json, Value};

use super::super::protocol::codes;
use super::platform::*;
use super::*;

const PAGE: &str = "https://downloads.example.test/page";

#[test]
fn download_page_comes_from_gui_constants() {
    let page = default_download_page();
    assert!(page.starts_with(HTTPS_PREFIX), "{page}");
    let (source, marker) = DOWNLOAD_PAGE;
    assert!(source.contains(&format!("{marker} \"{page}\"")));
}

#[cfg(feature = "me")]
#[test]
fn me_embedded_urls_exclude_team_download_page() {
    let team_marker = "TEAM_DOWNLOAD_PAGE_URL =";
    let team_page = constant_url(CONSTANTS_SOURCE, team_marker);
    assert!(team_page.starts_with(HTTPS_PREFIX));
    let (source, marker) = DOWNLOAD_PAGE;
    assert_eq!(marker, "ME_DOWNLOAD_PAGE_URL =");
    assert_eq!(source, ME_URLS_SOURCE);
    assert!(!source.contains(team_marker));
    assert!(!source.contains(team_page));
}

#[test]
fn target_names_match_gui_constants() {
    for (key, value) in [
        ("WINDOWS_10", TARGET_WINDOWS_10),
        ("WINDOWS_11", TARGET_WINDOWS_11),
        ("MACOS", TARGET_MACOS),
        ("LINUX", TARGET_LINUX),
        ("X86_64", ARCH_X86_64),
        ("AARCH64", ARCH_AARCH64),
    ] {
        assert!(
            CONSTANTS_SOURCE.contains(&format!("{key}: \"{value}\"")),
            "{key}"
        );
    }
    for value in [OS_VERSION_WINDOWS_10, OS_VERSION_WINDOWS_11] {
        assert!(CONSTANTS_SOURCE.contains(&format!("\"{value}\"")));
    }
    assert!(CONSTANTS_SOURCE.contains(&format!("WINDOWS_11_MIN_BUILD = {WINDOWS_11_MIN_BUILD}")));
}

#[test]
fn target_follows_gui_algorithm() {
    let win10 = resolve_target("windows", "x86_64", Some(19045));
    assert_eq!(win10.target, TARGET_WINDOWS_10);
    assert_eq!(win10.os_version, Some(OS_VERSION_WINDOWS_10));
    let win11 = resolve_target("windows", "x86_64", Some(22631));
    assert_eq!(win11.target, TARGET_WINDOWS_11);
    assert_eq!(
        resolve_target("windows", "x86_64", None).target,
        TARGET_WINDOWS_11
    );
    let mac = resolve_target("macos", "aarch64", None);
    assert_eq!(
        (mac.target, mac.arch, mac.os_version),
        (TARGET_MACOS, ARCH_AARCH64, None)
    );
    assert_eq!(resolve_target("linux", "x86_64", None).target, TARGET_LINUX);
}

#[test]
fn windows_build_is_third_segment() {
    assert_eq!(windows_build("10.0.22631.4317"), Some(22631));
    assert_eq!(windows_build("10.0"), None);
    assert_eq!(windows_build("10.0.x.1"), None);
}

#[test]
fn notice_needs_available_update_with_version() {
    assert_eq!(notice_from(&json!({"update_available": false}), PAGE), None);
    assert_eq!(
        notice_from(
            &json!({"update_available": true, "latest_version": " "}),
            PAGE
        ),
        None
    );
    let soft = notice_from(
        &json!({"update_available": true, "latest_version": "0.4.7"}),
        PAGE,
    )
    .unwrap();
    assert!(!soft.force_update);
    assert_eq!(soft.download_url, PAGE);
}

#[test]
fn policy_page_must_be_https() {
    let given = "https://dl.example.test/tui";
    let forced = notice_from(
        &json!({"update_available": true, "latest_version": "0.4.7", "force_update": true,
                "download_page_url": given}),
        PAGE,
    )
    .unwrap();
    assert!(forced.force_update);
    assert_eq!(forced.download_url, given);
    let plain = notice_from(
        &json!({"update_available": true, "latest_version": "0.4.7",
                "download_page_url": "http://dl.example.test"}),
        PAGE,
    )
    .unwrap();
    assert_eq!(plain.download_url, PAGE);
}

#[test]
fn site_url_wins_over_page_url_and_falls_back_in_order() {
    let site = "https://site.example.test/download";
    let page = "https://page.example.test/download";
    let pick = |extra: Value| {
        let mut response = json!({"update_available": true, "latest_version": "0.4.7"});
        response
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        notice_from(&response, PAGE).unwrap().download_url
    };
    assert_eq!(
        pick(json!({"download_site_url": site, "download_page_url": page})),
        site
    );
    assert_eq!(
        pick(json!({"download_site_url": null, "download_page_url": page})),
        page
    );
    assert_eq!(
        pick(json!({"download_site_url": "http://site.example.test"})),
        PAGE
    );
}

/// 不强制的提示（两条线都从策略应答造，不依赖各线多出来的字段）。
fn soft_notice() -> UpdateNotice {
    notice_from(
        &json!({"update_available": true, "latest_version": "0.4.7"}),
        PAGE,
    )
    .unwrap()
}

#[test]
fn forced_update_blocks_send_with_version_and_page() {
    state().notice = Some(soft_notice());
    assert!(guard_send().is_ok());
    assert_eq!(current()["latest_version"], "0.4.7");
    state().notice.as_mut().unwrap().force_update = true;
    let error = guard_send().unwrap_err();
    assert_eq!(error.code, codes::UPDATE_REQUIRED);
    let text = &error.message;
    assert!(text.contains("0.4.7") && text.contains(PAGE), "{text}");
    state().notice = None;
    assert!(guard_send().is_ok());
    assert!(current().is_null());
}

#[test]
fn failed_check_shows_only_without_a_previous_notice() {
    let mut policy = PolicyState::INITIAL;
    assert!(render(&policy).is_null());
    policy.check_failed = true;
    assert_eq!(
        render(&policy),
        json!({ "check_failed": true, "channel": channel::requested().wire_name() })
    );
    // 失败时沿用上次查到的提示，不改成失败。
    policy.notice = Some(soft_notice());
    assert_eq!(render(&policy)["latest_version"], "0.4.7");
    assert!(render(&policy).get(CHECK_FAILED_FIELD).is_none());
}
