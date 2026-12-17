use super::*;

/// 打包脚本源码：标记文件名必须和这里的常量一致。
const DIST_LIB_SOURCE: &str = include_str!("../../scripts/tui-dist-lib.mjs");

#[test]
fn defaults_to_installer() {
    assert_eq!(classify(None, false), InstallSource::Installer);
    assert_eq!(classify(Some(""), false), InstallSource::Installer);
    assert_eq!(classify(Some("other"), false), InstallSource::Installer);
}

#[test]
fn npm_env_wins_over_marker() {
    assert_eq!(classify(Some(NPM_VALUE), false), InstallSource::Npm);
    assert_eq!(classify(Some(NPM_VALUE), true), InstallSource::Npm);
    assert_eq!(classify(Some(" NPM "), false), InstallSource::Npm);
}

#[test]
fn marker_means_terminal_zip() {
    assert_eq!(classify(None, true), InstallSource::TerminalZip);
    assert_eq!(classify(Some("other"), true), InstallSource::TerminalZip);
}

#[test]
fn only_installer_allows_in_app_update() {
    assert!(InstallSource::Installer.allows_in_app_update());
    assert!(!InstallSource::Npm.allows_in_app_update());
    assert!(!InstallSource::TerminalZip.allows_in_app_update());
}

#[test]
fn wire_names_follow_the_bridge_protocol() {
    assert_eq!(InstallSource::Installer.wire_name(), "installer");
    assert_eq!(InstallSource::Npm.wire_name(), "npm");
    assert_eq!(InstallSource::TerminalZip.wire_name(), "terminal_zip");
}

#[test]
fn marker_file_is_found_next_to_exe() {
    let dir = tempfile::tempdir().expect("temp dir");
    assert!(!has_marker(dir.path()));
    std::fs::write(dir.path().join(TERMINAL_ZIP_MARKER), "").expect("write marker");
    assert!(has_marker(dir.path()));
}

#[test]
fn marker_name_matches_dist_script() {
    let line = format!("TERMINAL_ZIP_MARKER = \"{TERMINAL_ZIP_MARKER}\"");
    assert!(DIST_LIB_SOURCE.contains(&line), "{line}");
}

#[test]
fn env_name_matches_tui_client() {
    assert_eq!(INSTALL_SOURCE_ENV, stabledge_tui_client::INSTALL_SOURCE_ENV);
}

#[cfg(not(windows))]
#[test]
fn non_windows_is_always_installer() {
    assert_eq!(current(), InstallSource::Installer);
}
