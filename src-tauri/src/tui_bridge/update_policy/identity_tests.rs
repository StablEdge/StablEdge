use super::super::platform::{
    query_for, resolve_target, ARCH_AARCH64, ARCH_X86_64, OS_VERSION_WINDOWS_11, TARGET_MACOS,
    TARGET_WINDOWS_11,
};
use super::super::CONSTANTS_SOURCE;
use super::*;

#[test]
fn revision_param_matches_gui_constant() {
    assert!(CONSTANTS_SOURCE.contains(&format!("POLICY_REVISION_PARAM = \"{REVISION_PARAM}\"")));
}

fn identity(target: &str, revision: Option<u32>) -> PackageIdentity {
    PackageIdentity {
        target: target.into(),
        revision,
        installable: revision.is_some(),
    }
}

/// 平台参数 + 包身份 → 发出去的查询参数。
fn policy_query(
    os: &str,
    arch: &str,
    build: Option<u64>,
    identity: Option<&PackageIdentity>,
) -> Query {
    let target = resolve_target(os, arch, build);
    with_identity(query_for("0.4.6", &target), identity)
}

fn pairs<'a>(query: &'a [(&'static str, String)]) -> Vec<(&'static str, &'a str)> {
    query
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect()
}

#[test]
fn query_without_identity_is_unchanged() {
    assert_eq!(
        pairs(&policy_query("windows", "x86_64", Some(22631), None)),
        [
            ("current_version", "0.4.6"),
            ("target", TARGET_WINDOWS_11),
            ("arch", ARCH_X86_64),
            ("os_version", OS_VERSION_WINDOWS_11),
        ]
    );
    assert_eq!(
        pairs(&policy_query("macos", "aarch64", None, None)),
        [
            ("current_version", "0.4.6"),
            ("target", TARGET_MACOS),
            ("arch", ARCH_AARCH64),
        ]
    );
}

#[test]
fn query_uses_package_identity_with_revision() {
    let deb = identity("linux-deb", Some(7));
    assert_eq!(
        pairs(&policy_query("linux", "x86_64", None, Some(&deb))),
        [
            ("current_version", "0.4.6"),
            ("target", "linux-deb"),
            ("arch", ARCH_X86_64),
            (REVISION_PARAM, "7"),
        ]
    );
}

#[test]
fn query_skips_revision_when_identity_has_none() {
    let unknown = identity("linux-unknown", None);
    assert_eq!(
        pairs(&policy_query("linux", "aarch64", None, Some(&unknown))),
        [
            ("current_version", "0.4.6"),
            ("target", "linux-unknown"),
            ("arch", ARCH_AARCH64),
        ]
    );
}
