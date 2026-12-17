use serde_json::json;

use super::super::notice_from;
use super::*;

const PAGE: &str = "https://downloads.example.test/page";

fn forced(install_source: Option<&'static str>) -> UpdateNotice {
    UpdateNotice {
        force_update: true,
        latest_version: "0.4.7".into(),
        download_url: PAGE.into(),
        install_source,
        without_package: None,
    }
}

#[test]
fn install_source_is_serialized_only_when_known() {
    let without = serde_json::to_value(forced(None)).unwrap();
    assert!(without.get("install_source").is_none(), "{without}");
    for source in [
        InstallSource::Installer,
        InstallSource::Npm,
        InstallSource::TerminalZip,
    ] {
        let value = serde_json::to_value(forced(Some(source.wire_name()))).unwrap();
        assert_eq!(value["install_source"], source.wire_name());
        assert_eq!(value["latest_version"], "0.4.7");
    }
}

#[test]
fn policy_response_alone_carries_no_install_source() {
    let notice = notice_from(
        &json!({"update_available": true, "latest_version": "0.4.7"}),
        PAGE,
    )
    .unwrap();
    assert_eq!(notice.install_source, None);
}

#[test]
fn required_error_follows_install_source() {
    let notice = forced(None);
    let installer = required_error(&notice, InstallSource::Installer);
    assert_eq!(installer.code, codes::UPDATE_REQUIRED);
    assert_eq!(
        installer.detail.message_key.as_deref(),
        Some(keys::UPDATE_REQUIRED)
    );
    assert!(installer.message.contains(PAGE));
    let npm = required_error(&notice, InstallSource::Npm);
    assert_eq!(
        npm.detail.message_key.as_deref(),
        Some(keys::UPDATE_REQUIRED_NPM)
    );
    let command = stabledge_tui_client::NPM_UPDATE_COMMAND;
    assert!(npm.message.contains(command) && !npm.message.contains(PAGE));
    let zip = required_error(&notice, InstallSource::TerminalZip);
    assert_eq!(
        zip.detail.message_key.as_deref(),
        Some(keys::UPDATE_REQUIRED_ZIP)
    );
    assert!(zip.message.contains(PAGE) && zip.message.contains("0.4.7"));
}
