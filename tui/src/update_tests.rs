use super::*;
use serde_json::json;

const PAGE: &str = "https://example.test/download";

fn notice(force: bool, source: Option<&str>, url: &str) -> UpdateNotice {
    let mut value = json!({"force_update": force, "latest_version": "0.4.7", "download_url": url});
    if let Some(source) = source {
        value["install_source"] = Value::from(source);
    }
    UpdateNotice::parse(&value).unwrap()
}

#[test]
fn null_or_missing_version_means_no_update() {
    assert_eq!(UpdateNotice::parse(&Value::Null), None);
    assert_eq!(UpdateNotice::parse(&json!({"force_update": true})), None);
    assert_eq!(UpdateNotice::parse(&json!({"latest_version": "  "})), None);
}

#[test]
fn forced_notice_names_version_and_page() {
    let notice = notice(true, None, PAGE);
    assert!(notice.force);
    assert_eq!(notice.source, InstallSource::Installer);
    assert_eq!(notice.status_text(), "必须更新到 0.4.7");
    assert_eq!(
        notice.required_message(),
        "需要更新到 0.4.7，请下载新包：https://example.test/download"
    );
}

#[test]
fn soft_notice_is_a_light_hint() {
    let notice = UpdateNotice::parse(&json!({"latest_version": "0.4.7"})).unwrap();
    assert!(!notice.force);
    assert_eq!(notice.status_text(), "有新版本 0.4.7");
    assert_eq!(notice.required_message(), "需要更新到 0.4.7，请下载新包。");
}

#[test]
fn install_source_is_optional_and_unknown_values_mean_installer() {
    assert_eq!(notice(false, None, PAGE).source, InstallSource::Installer);
    assert_eq!(
        notice(false, Some("installer"), PAGE).source,
        InstallSource::Installer
    );
    assert_eq!(
        notice(false, Some("future"), PAGE).source,
        InstallSource::Installer
    );
    assert_eq!(notice(false, Some("npm"), PAGE).source, InstallSource::Npm);
    assert_eq!(
        notice(false, Some("terminal_zip"), PAGE).source,
        InstallSource::TerminalZip
    );
}

#[test]
fn installer_keeps_the_download_page() {
    let notice = notice(true, Some("installer"), PAGE);
    assert_eq!(
        notice.required_message(),
        crate::t!("tui:update.requiredWithUrl", version = "0.4.7", url = PAGE)
    );
    assert_eq!(
        notice.status_text(),
        crate::t!("tui:update.forced", version = "0.4.7")
    );
}

#[test]
fn npm_points_to_npm_update_instead_of_the_page() {
    let forced = notice(true, Some("npm"), PAGE);
    let message = forced.required_message();
    assert_eq!(
        message,
        crate::t!(
            "tui:update.requiredNpm",
            version = "0.4.7",
            command = NPM_UPDATE_COMMAND
        )
    );
    assert!(
        message.contains(NPM_UPDATE_COMMAND) && !message.contains(PAGE),
        "{message}"
    );
    let soft = notice(false, Some("npm"), PAGE);
    assert!(soft.status_text().contains(NPM_UPDATE_COMMAND));
    assert_eq!(
        forced.status_text(),
        crate::t!("tui:update.forced", version = "0.4.7")
    );
}

#[test]
fn terminal_zip_asks_for_a_new_zip_from_the_page() {
    let with_page = notice(true, Some("terminal_zip"), PAGE);
    assert_eq!(
        with_page.required_message(),
        crate::t!(
            "tui:update.requiredZipWithUrl",
            version = "0.4.7",
            url = PAGE
        )
    );
    assert!(with_page.required_message().contains(PAGE));
    let without_page = notice(true, Some("terminal_zip"), "");
    assert_eq!(
        without_page.required_message(),
        crate::t!("tui:update.requiredZip", version = "0.4.7")
    );
    assert_eq!(
        notice(false, Some("terminal_zip"), PAGE).status_text(),
        crate::t!("tui:update.available", version = "0.4.7")
    );
}

#[test]
fn npm_update_command_is_not_translated() {
    let package = if cfg!(feature = "me") {
        "stabledge-me"
    } else {
        "stabledge"
    };
    assert_eq!(NPM_UPDATE_COMMAND, format!("npm update -g {package}"));
}

#[test]
fn unavailable_channel_never_forces_or_reports_failure() {
    let forced = json!({"force_update": true, "latest_version": "0.4.7", "check_failed": true});
    let mut unavailable = forced.clone();
    unavailable["channel"] = Value::from("unavailable");
    assert!(channel_unavailable(&unavailable));
    assert_eq!(UpdateNotice::parse(&unavailable), None);
    assert!(!check_failed(
        &json!({"check_failed": true, "channel": "unavailable"})
    ));
    // 缺字段按 gui、terminal 照旧：该强更还是强更。
    for channel in [None, Some("gui"), Some("terminal")] {
        let mut value = forced.clone();
        if let Some(channel) = channel {
            value["channel"] = Value::from(channel);
        }
        assert!(!channel_unavailable(&value));
        assert!(UpdateNotice::parse(&value).is_some_and(|n| n.force));
    }
}
