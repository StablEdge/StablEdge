use super::installer::*;
use super::layout;
use super::manifest::tests_platforms::parse_repo_manifest;
use super::manifest::{ManifestError, PluginManifest, PluginRequestedPermission};
use super::registry::PluginRegistry;
use super::trust::{PluginInstallAttribution, TRUST_USER_APPROVED_UNSIGNED};
use ed25519_dalek::VerifyingKey;
use std::path::Path;

fn verify_packaged_source(relative: &str) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
    let raw = std::fs::read(source.join(layout::MANIFEST_FILE)).expect("plugin manifest");
    let manifest = parse_packaged_manifest(relative, &raw);
    manifest
        .verify_files(&source)
        .unwrap_or_else(|error| panic!("{relative} file hashes: {error}"));
    let key = VerifyingKey::from_bytes(&official_publisher_key().to_bytes()).unwrap();
    manifest
        .verify_signature(&key)
        .unwrap_or_else(|error| panic!("{relative} official signature: {error}"));
}

/// 11-23 三个示例升 v3 前原样冻结的 v2 包（清单、payload、官方签名都不动），保住 v2 解析、
/// 文件哈希和 legacy 签名字节的回归覆盖。
const LEGACY_V2_FIXTURES: [&str; 3] = [
    "../plugin/test-fixtures/legacy-v2/idea-board",
    "../plugin/test-fixtures/legacy-v2/task-board",
    "../plugin/test-fixtures/legacy-v2/workspace-example",
];

/// 冻结的 v2 夹具只声明 Windows 和 macOS，签名覆盖清单字节、不能补 Linux；在 Linux 上它们只允许
/// 因平台被拒（平台是 `validate` 最后一步，其余 schema 校验都已跑过），哈希和签名照验。
/// 其它平台、其它包仍必须整体通过 `parse`。
fn parse_packaged_manifest(relative: &str, raw: &[u8]) -> PluginManifest {
    match PluginManifest::parse(raw) {
        Err(ManifestError::UnsupportedPlatform)
            if cfg!(target_os = "linux") && LEGACY_V2_FIXTURES.contains(&relative) =>
        {
            parse_repo_manifest(raw)
        }
        result => result.unwrap_or_else(|error| panic!("{relative} manifest schema: {error}")),
    }
}

#[test]
fn packaged_examples_verify() {
    for relative in [
        "../plugin/examples/idea-board",
        "../plugin/examples/task-board",
        "../plugin/examples/worker-ocr",
        "../plugin/examples/workspace-example",
    ]
    .into_iter()
    .chain(LEGACY_V2_FIXTURES)
    {
        verify_packaged_source(relative);
    }
}

#[test]
fn legacy_v2_fixtures_stay_schema_v2() {
    for relative in LEGACY_V2_FIXTURES {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        let raw = std::fs::read(source.join(layout::MANIFEST_FILE)).unwrap();
        let manifest = parse_packaged_manifest(relative, &raw);
        assert_eq!(manifest.schema_version, 2, "{relative}");
        assert!(manifest.publisher_key_id.is_none(), "{relative}");
    }
}

#[test]
fn publisher_key_change_does_not_block_user_approved_upgrade() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/examples/worker-ocr");
    let raw = std::fs::read(source.join(layout::MANIFEST_FILE)).unwrap();
    let manifest = PluginManifest::parse(&raw).unwrap();
    let root = tempfile::tempdir().unwrap();
    let registry = PluginRegistry::new(root.path().to_path_buf());
    registry
        .upsert(&manifest, "publisher", "disabled", "hash", &[])
        .unwrap();
    let previous = registry.get(&manifest.plugin_id).unwrap();
    let mut changed = manifest.clone();
    changed.publisher_key_id = Some("different-publisher-key".into());
    assert!(ensure_publisher_continuity(previous.as_ref(), &changed, None).is_ok());
}

#[test]
fn publisher_name_must_remain_stable_across_upgrades() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/examples/worker-ocr");
    let raw = std::fs::read(source.join(layout::MANIFEST_FILE)).unwrap();
    let manifest = PluginManifest::parse(&raw).unwrap();
    let root = tempfile::tempdir().unwrap();
    let registry = PluginRegistry::new(root.path().to_path_buf());
    registry
        .upsert(&manifest, "developer", "disabled", "hash", &[])
        .unwrap();
    let previous = registry.get(&manifest.plugin_id).unwrap();
    let mut changed = manifest.clone();
    changed.publisher = "Different Publisher".into();
    assert!(ensure_publisher_continuity(previous.as_ref(), &changed, None).is_err());
}

#[test]
fn unsigned_upgrade_is_bound_to_the_installing_user() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/examples/worker-ocr");
    let raw = std::fs::read(source.join(layout::MANIFEST_FILE)).unwrap();
    let mut manifest = PluginManifest::parse(&raw).unwrap();
    manifest.publisher_key_id = None;
    manifest.signature = None;
    let root = tempfile::tempdir().unwrap();
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let owner = PluginInstallAttribution::new("user-a".into(), "device-a".into());
    registry
        .upsert_with_trust(
            &manifest,
            "developer",
            "disabled",
            "hash",
            &[],
            TRUST_USER_APPROVED_UNSIGNED,
            Some(&owner),
        )
        .unwrap();
    let previous = registry.get(&manifest.plugin_id).unwrap();
    let other = PluginInstallAttribution::new("user-b".into(), "device-a".into());
    assert!(ensure_publisher_continuity(previous.as_ref(), &manifest, Some(&owner)).is_ok());
    assert!(ensure_publisher_continuity(previous.as_ref(), &manifest, Some(&other)).is_err());
}

#[test]
fn install_optional_grant_selection_accepts_declared_workspace_and_host_permissions() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin/examples/worker-ocr");
    let raw = std::fs::read(source.join(layout::MANIFEST_FILE)).unwrap();
    let mut manifest = PluginManifest::parse(&raw).unwrap();
    manifest
        .requested_permissions
        .push(PluginRequestedPermission {
            permission: "storage.kv".to_owned(),
            worker: "main".to_owned(),
            optional: true,
            scope: None,
        });
    let selected = [PluginInstallGrantSelection {
        permission: "storage.kv".to_owned(),
        worker: None,
    }];
    assert!(validate_optional_grant_selection(&manifest, Some(&selected)).is_ok());

    let undeclared = [PluginInstallGrantSelection {
        permission: "storage.blob".to_owned(),
        worker: None,
    }];
    assert!(validate_optional_grant_selection(&manifest, Some(&undeclared)).is_err());

    manifest
        .requested_permissions
        .push(PluginRequestedPermission {
            permission: "net.fetch".to_owned(),
            worker: "host".to_owned(),
            optional: true,
            scope: None,
        });
    let host_permission = [PluginInstallGrantSelection {
        permission: "net.fetch".to_owned(),
        worker: Some("host".to_owned()),
    }];
    assert!(validate_optional_grant_selection(&manifest, Some(&host_permission)).is_ok());

    manifest
        .requested_permissions
        .push(PluginRequestedPermission {
            permission: "ui.open_external".to_owned(),
            worker: "host".to_owned(),
            optional: true,
            scope: None,
        });
    let workspace_permission_with_host_runtime = [PluginInstallGrantSelection {
        permission: "ui.open_external".to_owned(),
        worker: None,
    }];
    assert!(validate_optional_grant_selection(
        &manifest,
        Some(&workspace_permission_with_host_runtime)
    )
    .is_ok());
}
