use super::*;

#[cfg(feature = "gui")]
#[test]
fn bundle_types_map_to_package_kinds() {
    use tauri::utils::config::BundleType;
    assert_eq!(
        PackageKind::from_bundle(Some(BundleType::Deb)),
        PackageKind::Deb
    );
    assert_eq!(
        PackageKind::from_bundle(Some(BundleType::Rpm)),
        PackageKind::Rpm
    );
    for other in [
        None,
        Some(BundleType::AppImage),
        Some(BundleType::Nsis),
        Some(BundleType::Msi),
        Some(BundleType::App),
        Some(BundleType::Dmg),
    ] {
        assert_eq!(PackageKind::from_bundle(other), PackageKind::Unknown);
    }
}

#[test]
fn package_kind_markers_follow_the_packaging_contract() {
    assert_eq!(PackageKind::from_marker("deb"), PackageKind::Deb);
    assert_eq!(PackageKind::from_marker("rpm\n"), PackageKind::Rpm);
    assert_eq!(PackageKind::from_marker("  deb  "), PackageKind::Deb);
    for bad in ["", "DEB", "appimage", "deb rpm", "linux-deb"] {
        assert_eq!(
            PackageKind::from_marker(bad),
            PackageKind::Unknown,
            "{bad:?}"
        );
    }
}

#[test]
fn targets_follow_the_server_contract() {
    assert_eq!(PackageKind::Deb.target(), "linux-deb");
    assert_eq!(PackageKind::Rpm.target(), "linux-rpm");
    assert_eq!(PackageKind::Unknown.target(), "linux-unknown");
}

#[test]
fn unknown_builds_never_report_a_revision() {
    assert_eq!(PackageKind::Deb.reported_revision(Some(3)), Some(3));
    assert_eq!(PackageKind::Rpm.reported_revision(Some(3)), Some(3));
    assert_eq!(PackageKind::Unknown.reported_revision(Some(3)), None);
    assert_eq!(PackageKind::Deb.reported_revision(None), None);
    assert!(!PackageKind::Unknown.supports_install());
}

#[test]
fn revisions_must_be_plain_positive_decimals() {
    assert_eq!(parse_revision("1"), Some(1));
    assert_eq!(parse_revision("10"), Some(10));
    assert_eq!(parse_revision("2147483647"), Some(2_147_483_647));
    for bad in [
        "",
        "0",
        "01",
        "-1",
        "+1",
        " 1",
        "1 ",
        "1\n",
        "2147483648",
        "4294967296",
        "1.0",
        "１",
    ] {
        assert_eq!(parse_revision(bad), None, "{bad:?}");
    }
}

#[test]
fn the_build_revision_is_compiled_in() {
    // 仓库里的 `src-tauri/linux/package-revision` 是合法修订号；Linux 构建脚本会拒绝不合法的。
    assert!(local_revision().is_some(), "{LOCAL_PACKAGE_REVISION_RAW:?}");
}

#[cfg(target_os = "linux")]
#[test]
fn linux_identity_matches_the_detected_kind() {
    let kind = detect_kind();
    let identity = package_identity().expect("Linux 上总有包身份");
    assert_eq!(identity.target, kind.target());
    assert_eq!(identity.installable, kind.supports_install());
    assert_eq!(identity.revision, kind.reported_revision(local_revision()));
}
