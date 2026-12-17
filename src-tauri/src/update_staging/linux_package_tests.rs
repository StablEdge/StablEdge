use std::cmp::Ordering;

use semver::Version;
use serde_json::json;

use super::*;

#[test]
fn magic_bytes_identify_each_kind() {
    let deb = b"!<arch>\ndebian-binary";
    let rpm = [0xED, 0xAB, 0xEE, 0xDB, 0x03, 0x00];
    let exe = b"MZ\x90\x00";
    assert!(PackageKind::Deb.matches(deb));
    assert!(!PackageKind::Deb.matches(&rpm));
    assert!(PackageKind::Rpm.matches(&rpm));
    assert!(!PackageKind::Rpm.matches(deb));
    for kind in [PackageKind::Deb, PackageKind::Rpm, PackageKind::Unknown] {
        assert!(!kind.matches(exe), "{kind:?}");
        assert!(!kind.matches(b""), "{kind:?}");
    }
    assert!(!PackageKind::Unknown.matches(deb));
}

#[test]
fn package_file_names_reuse_the_version_rules() {
    assert_eq!(
        package_file_name("0.4.6", PackageKind::Deb).as_deref(),
        Some("update-0.4.6.deb")
    );
    assert_eq!(
        package_file_name("0.4.6", PackageKind::Rpm).as_deref(),
        Some("update-0.4.6.rpm")
    );
    assert_eq!(package_file_name("0.4.6", PackageKind::Unknown), None);
    for bad in ["", "../0.4.6", "0.4.6/x", "0.4 6"] {
        assert_eq!(package_file_name(bad, PackageKind::Deb), None, "{bad}");
    }
}

#[test]
fn staged_linux_files_are_swept_on_linux_only() {
    let deb = package_file_name("0.4.6", PackageKind::Deb).expect("name");
    let rpm = package_file_name("0.4.6", PackageKind::Rpm).expect("name");
    let linux = cfg!(target_os = "linux");
    assert_eq!(super::super::cache::is_staging_file(&deb), linux);
    assert_eq!(super::super::cache::is_staging_file(&rpm), linux);
    assert!(super::super::cache::is_staging_file(&format!("{deb}.part")));
}

#[test]
fn manifest_revision_accepts_numbers_and_decimal_strings() {
    assert_eq!(
        manifest_revision(&json!({ "revision": 2 })),
        ManifestRevision::Valid(2)
    );
    assert_eq!(
        manifest_revision(&json!({ "revision": "7" })),
        ManifestRevision::Valid(7)
    );
    assert_eq!(
        manifest_revision(&json!({ "version": "0.4.6" })),
        ManifestRevision::Missing
    );
    assert_eq!(
        manifest_revision(&json!({ "revision": null })),
        ManifestRevision::Missing
    );
    for bad in [
        json!({ "revision": 0 }),
        json!({ "revision": -1 }),
        json!({ "revision": 1.5 }),
        json!({ "revision": 2_147_483_648_u64 }),
        json!({ "revision": "02" }),
        json!({ "revision": "" }),
        json!({ "revision": true }),
        json!({ "revision": [1] }),
    ] {
        assert_eq!(manifest_revision(&bad), ManifestRevision::Invalid, "{bad}");
    }
    assert_eq!(ManifestRevision::Valid(3).value(), Some(3));
    assert_eq!(ManifestRevision::Invalid.value(), None);
    assert_eq!(ManifestRevision::Missing.value(), None);
}

#[test]
fn newer_versions_win_regardless_of_revision() {
    for remote in [
        ManifestRevision::Missing,
        ManifestRevision::Invalid,
        ManifestRevision::Valid(1),
    ] {
        assert!(is_newer(Ordering::Greater, remote, Some(5)), "{remote:?}");
        assert!(is_newer(Ordering::Greater, remote, None), "{remote:?}");
    }
}

#[test]
fn same_version_needs_a_strictly_higher_known_revision() {
    assert!(is_newer(
        Ordering::Equal,
        ManifestRevision::Valid(2),
        Some(1)
    ));
    assert!(!is_newer(
        Ordering::Equal,
        ManifestRevision::Valid(1),
        Some(1)
    ));
    assert!(!is_newer(
        Ordering::Equal,
        ManifestRevision::Valid(1),
        Some(2)
    ));
    assert!(!is_newer(Ordering::Equal, ManifestRevision::Valid(2), None));
    assert!(!is_newer(
        Ordering::Equal,
        ManifestRevision::Missing,
        Some(1)
    ));
    assert!(!is_newer(
        Ordering::Equal,
        ManifestRevision::Invalid,
        Some(1)
    ));
}

#[test]
fn package_style_versions_split_off_the_revision() {
    let split = |text: &str| {
        let (base, revision) = split_package_version(&Version::parse(text).expect("semver"));
        (base.to_string(), revision)
    };
    assert_eq!(split("0.4.6-2"), ("0.4.6".to_owned(), Some(2)));
    assert_eq!(split("0.4.6"), ("0.4.6".to_owned(), None));
    for kept in ["0.4.6-beta.1", "0.4.6-0", "0.4.6-1+build"] {
        assert_eq!(split(kept), (kept.to_owned(), None), "{kept}");
    }
    // 带前导零的写法 semver 本身就不收，到不了拆分这一步；比较时按「读不出来」算。
    assert!(Version::parse("0.4.6-01").is_err());
    assert_eq!(
        compare_package_versions("0.4.6-01", "0.4.6"),
        (Ordering::Less, None)
    );
}

#[test]
fn package_versions_compare_without_the_revision_suffix() {
    assert_eq!(
        compare_package_versions("0.4.6-2", "0.4.6"),
        (Ordering::Equal, Some(2))
    );
    assert_eq!(
        compare_package_versions("0.4.7", "0.4.6"),
        (Ordering::Greater, None)
    );
    assert_eq!(
        compare_package_versions("v0.4.7-1", "0.4.6-3"),
        (Ordering::Greater, Some(1))
    );
    assert_eq!(
        compare_package_versions("0.4.5", "0.4.6"),
        (Ordering::Less, None)
    );
    assert_eq!(
        compare_package_versions("not-a-version", "0.4.6"),
        (Ordering::Less, None)
    );
}

#[test]
fn the_manifest_field_wins_over_the_version_suffix() {
    assert_eq!(
        effective_revision(ManifestRevision::Missing, Some(2)),
        ManifestRevision::Valid(2)
    );
    assert_eq!(
        effective_revision(ManifestRevision::Valid(3), Some(2)),
        ManifestRevision::Valid(3)
    );
    assert_eq!(
        effective_revision(ManifestRevision::Invalid, Some(2)),
        ManifestRevision::Invalid
    );
    assert_eq!(
        effective_revision(ManifestRevision::Missing, None),
        ManifestRevision::Missing
    );
}

#[test]
fn older_versions_never_count() {
    assert!(!is_newer(
        Ordering::Less,
        ManifestRevision::Valid(9),
        Some(1)
    ));
    assert!(!is_newer(Ordering::Less, ManifestRevision::Missing, None));
}
