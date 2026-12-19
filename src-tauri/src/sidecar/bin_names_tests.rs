//! `bin_names.rs` 的单测（从 `bin_names.rs` 拆出，守行数基线）。

use super::*;
use std::path::Path;

const LINUX: bool = true;
const DEBUG: bool = true;
#[cfg(not(feature = "me"))]
const RELEASE_CONF: &str = include_str!("../../tauri.linux-release.conf.json");
#[cfg(not(feature = "me"))]
const DESKTOP_TEMPLATE: &str = include_str!("../../linux/stabledge.desktop.hbs");
#[cfg(not(feature = "me"))]
const DESKTOP_TEMPLATE_PATH: &str = "linux/stabledge.desktop.hbs";
#[cfg(not(feature = "me"))]
const DESKTOP_DISPLAY_NAME: &str = PRODUCT_DISPLAY_NAME;
// Me：包名、辅助程序、桌面入口由最后叠上的 tauri.me.linux.conf.json 定，显示名取 flavor::DISPLAY_NAME。
#[cfg(feature = "me")]
const RELEASE_CONF: &str = include_str!("../../tauri.me.linux.conf.json");
#[cfg(feature = "me")]
const DESKTOP_TEMPLATE: &str = include_str!("../../linux/me/stabledge-me.desktop.hbs");
#[cfg(feature = "me")]
const DESKTOP_TEMPLATE_PATH: &str = "linux/me/stabledge-me.desktop.hbs";
#[cfg(feature = "me")]
const DESKTOP_DISPLAY_NAME: &str = PRODUCT_DISPLAY_NAME;
const DESKTOP_NAME_KEY: &str = "Name=";
const OTHER_FLAVOR_NAME: &str = "StablEdge Internal";

#[test]
fn linux_release_only_accepts_new_names() {
    for bin in [&SIDECAR, &CONNECTOR] {
        assert_eq!(candidate_names(bin, LINUX, !DEBUG), [bin.linux_release]);
    }
}

#[test]
fn linux_debug_puts_new_names_before_legacy_names() {
    for bin in [&SIDECAR, &CONNECTOR] {
        assert_eq!(
            candidate_names(bin, LINUX, DEBUG),
            [bin.linux_release, bin.linux_legacy]
        );
    }
}

#[test]
fn non_linux_keeps_host_names_in_every_build() {
    for bin in [&SIDECAR, &CONNECTOR] {
        assert_eq!(candidate_names(bin, !LINUX, DEBUG), [bin.host]);
        assert_eq!(candidate_names(bin, !LINUX, !DEBUG), [bin.host]);
    }
}

#[test]
fn current_build_follows_rule() {
    for bin in [&SIDECAR, &CONNECTOR] {
        assert_eq!(
            current_names(bin),
            candidate_names(bin, cfg!(target_os = "linux"), cfg!(debug_assertions))
        );
    }
}

#[test]
#[cfg(all(target_os = "windows", not(feature = "me")))]
fn windows_names_are_locked() {
    assert_eq!(SIDECAR.host.plain, "agent-sidecar.exe");
    assert_eq!(
        SIDECAR.host.triple,
        "agent-sidecar-x86_64-pc-windows-msvc.exe"
    );
    assert_eq!(CONNECTOR.host.plain, "channel-connector.exe");
    assert_eq!(
        CONNECTOR.host.triple,
        "channel-connector-x86_64-pc-windows-msvc.exe"
    );
}

#[test]
fn host_names_follow_product_stems() {
    use crate::product::{bundled_binary_names, CONNECTOR_BIN_STEM, SIDECAR_BIN_STEM};
    for (bin, stem) in [
        (&SIDECAR, SIDECAR_BIN_STEM),
        (&CONNECTOR, CONNECTOR_BIN_STEM),
    ] {
        let (plain, triple) = bundled_binary_names(stem);
        assert_eq!(
            (bin.host.plain, bin.host.triple),
            (plain.as_str(), triple.as_str())
        );
        assert_eq!(bin.linux_legacy.plain, stem);
    }
}

#[test]
fn linux_names_differ_only_by_prefix() {
    for bin in [&SIDECAR, &CONNECTOR] {
        let legacy_suffix = bin.linux_legacy.triple.strip_prefix(bin.linux_legacy.plain);
        let release_suffix = bin
            .linux_release
            .triple
            .strip_prefix(bin.linux_release.plain);
        assert!(legacy_suffix.is_some(), "{bin:?}");
        assert_eq!(legacy_suffix, release_suffix, "{bin:?}");
        let base = bin
            .linux_legacy
            .plain
            .strip_suffix(crate::linux_package_layout::FROZEN_SUFFIX)
            .unwrap();
        assert_eq!(
            bin.linux_release.plain,
            format!("{LINUX_PACKAGE_NAME}-{base}")
        );
    }
}

#[test]
fn release_conf_matches_module_names() {
    let conf: serde_json::Value = serde_json::from_str(RELEASE_CONF).unwrap();
    assert_eq!(conf["productName"], LINUX_PACKAGE_NAME);
    assert_eq!(conf["mainBinaryName"], LINUX_MAIN_PROGRAM);
    let bundled: Vec<&str> = conf["bundle"]["externalBin"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            Path::new(entry.as_str().unwrap())
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
        })
        .collect();
    assert_eq!(
        bundled,
        [SIDECAR.linux_release.plain, CONNECTOR.linux_release.plain]
    );
    let linux = &conf["bundle"]["linux"];
    assert_eq!(linux["deb"]["desktopTemplate"], DESKTOP_TEMPLATE_PATH);
    assert_eq!(linux["rpm"]["desktopTemplate"], DESKTOP_TEMPLATE_PATH);
}

#[test]
fn desktop_template_shows_display_name() {
    let names: Vec<&str> = DESKTOP_TEMPLATE
        .lines()
        .filter_map(|line| line.strip_prefix(DESKTOP_NAME_KEY))
        .collect();
    assert_eq!(names, [DESKTOP_DISPLAY_NAME]);
}

#[test]
fn display_name_only_rewrites_linux_package_name() {
    assert_eq!(
        display_product_name(LINUX_PACKAGE_NAME),
        PRODUCT_DISPLAY_NAME
    );
    assert_eq!(
        display_product_name(PRODUCT_DISPLAY_NAME),
        PRODUCT_DISPLAY_NAME
    );
    assert_eq!(display_product_name(OTHER_FLAVOR_NAME), OTHER_FLAVOR_NAME);
}
