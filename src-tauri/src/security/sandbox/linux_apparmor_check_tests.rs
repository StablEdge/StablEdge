use std::fs;

use tempfile::TempDir;

use super::{advise, inspect, AppArmorProfileAdvice, AppArmorProfileFacts, ProfilePaths};

const PACKAGED_TEXT: &str = "packaged profile\n";
const EDITED_TEXT: &str = "packaged profile\nlocal edit\n";

/// 一个假的系统：四个路径都在临时目录下，开始时只有包里那份。
struct FakeSystem {
    /// 只为持有目录。
    _root: TempDir,
    paths: ProfilePaths,
}

impl FakeSystem {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let paths = ProfilePaths {
            profile: root.path().join("profile"),
            disable_link: root.path().join("disable-link"),
            packaged: root.path().join("packaged"),
            saved_packaged: root.path().join("profile.dpkg-dist"),
        };
        fs::write(&paths.packaged, PACKAGED_TEXT).expect("write packaged");
        Self { _root: root, paths }
    }

    fn install(&self, text: &str) {
        fs::write(&self.paths.profile, text).expect("write profile");
    }
}

#[test]
fn missing_profile_is_to_be_installed() {
    let system = FakeSystem::new();
    let report = inspect(&system.paths);
    assert_eq!(
        report.facts,
        AppArmorProfileFacts {
            installed: false,
            disabled: false,
            matches_packaged: None,
            packaged_copy_saved: false,
            packaged_available: true,
        }
    );
    assert_eq!(report.advice, AppArmorProfileAdvice::Install);
}

#[test]
fn missing_profile_without_the_packaged_one_calls_for_reinstalling_the_package() {
    let system = FakeSystem::new();
    fs::remove_file(&system.paths.packaged).expect("remove packaged");
    let report = inspect(&system.paths);
    assert!(!report.facts.installed);
    assert!(!report.facts.packaged_available);
    assert_eq!(report.advice, AppArmorProfileAdvice::ReinstallPackage);
}

#[test]
fn disabled_profile_is_to_be_enabled() {
    let system = FakeSystem::new();
    system.install(PACKAGED_TEXT);
    let paths = &system.paths;
    std::os::unix::fs::symlink(&paths.profile, &paths.disable_link).expect("symlink");
    let report = inspect(paths);
    assert!(report.facts.disabled);
    assert_eq!(report.facts.matches_packaged, Some(true));
    assert_eq!(report.advice, AppArmorProfileAdvice::Enable);
}

#[test]
fn dangling_disable_link_does_not_count_as_disabled() {
    let system = FakeSystem::new();
    system.install(PACKAGED_TEXT);
    let paths = &system.paths;
    let gone = paths.profile.with_extension("gone");
    std::os::unix::fs::symlink(gone, &paths.disable_link).expect("symlink");
    assert!(!inspect(paths).facts.disabled);
}

#[test]
fn edited_profile_is_to_be_replaced_by_the_packaged_one() {
    let system = FakeSystem::new();
    system.install(EDITED_TEXT);
    fs::write(&system.paths.saved_packaged, PACKAGED_TEXT).expect("write saved copy");
    let report = inspect(&system.paths);
    assert_eq!(report.facts.matches_packaged, Some(false));
    assert!(report.facts.packaged_copy_saved);
    assert_eq!(report.advice, AppArmorProfileAdvice::RestorePackaged);
}

#[test]
fn intact_profile_is_to_be_reloaded() {
    let system = FakeSystem::new();
    system.install(PACKAGED_TEXT);
    let report = inspect(&system.paths);
    assert_eq!(report.facts.matches_packaged, Some(true));
    assert_eq!(report.advice, AppArmorProfileAdvice::Reload);
}

#[test]
fn profile_that_cannot_be_compared_is_to_be_reloaded() {
    let system = FakeSystem::new();
    system.install(PACKAGED_TEXT);
    fs::remove_file(&system.paths.packaged).expect("remove packaged");
    let report = inspect(&system.paths);
    assert_eq!(report.facts.matches_packaged, None);
    assert!(!report.facts.packaged_available);
    assert_eq!(report.advice, AppArmorProfileAdvice::Reload);
}

#[test]
fn earlier_conditions_take_precedence() {
    let all_wrong = AppArmorProfileFacts {
        installed: false,
        disabled: true,
        matches_packaged: Some(false),
        packaged_copy_saved: true,
        packaged_available: true,
    };
    assert_eq!(advise(all_wrong), AppArmorProfileAdvice::Install);
    let nothing_to_install = AppArmorProfileFacts {
        packaged_available: false,
        ..all_wrong
    };
    assert_eq!(
        advise(nothing_to_install),
        AppArmorProfileAdvice::ReinstallPackage
    );
    let disabled_and_edited = AppArmorProfileFacts {
        installed: true,
        ..all_wrong
    };
    assert_eq!(advise(disabled_and_edited), AppArmorProfileAdvice::Enable);
}

#[test]
fn report_serializes_with_stable_names() {
    let system = FakeSystem::new();
    let value = serde_json::to_value(inspect(&system.paths)).expect("serialize");
    assert_eq!(
        value,
        serde_json::json!({
            "facts": {
                "installed": false,
                "disabled": false,
                "matchesPackaged": null,
                "packagedCopySaved": false,
                "packagedAvailable": true,
            },
            "advice": "install",
        })
    );
}
