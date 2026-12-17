//! `workspaces[].drops`（文件拖放声明）的清单校验测试。
//! 与 `tests.rs` 分文件只为守住单文件行数上限，样例复用那边的 `v3_manifest()`。

use super::tests::v3_manifest;
use super::*;

#[test]
fn v3_workspace_drops_requires_storage_blob_and_tight_bounds() {
    // 合法声明 + storage.blob 权限 → 通过。
    let mut value = v3_manifest();
    value["contributions"]["workspaces"][0]["drops"] = serde_json::json!({
        "extensions": ["wav", "mp3"],
        "max_files": 4,
        "max_bytes": 64 * 1024 * 1024
    });
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({"permission": "storage.blob", "worker": "main"}));
    let manifest: PluginManifest = serde_json::from_value(value.clone()).unwrap();
    assert!(manifest.validate().is_ok());
    assert_eq!(
        manifest.effective_workspaces()[0]
            .drops
            .as_ref()
            .unwrap()
            .max_files,
        4
    );

    // 没有 storage.blob → drops 是死配置，解析期拒绝。
    let mut without_permission = v3_manifest();
    without_permission["contributions"]["workspaces"][0]["drops"] = serde_json::json!({
        "extensions": ["wav"],
        "max_files": 1,
        "max_bytes": 1024
    });
    let manifest: PluginManifest = serde_json::from_value(without_permission).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("contributions"))
    ));

    // 取值越界（大写扩展名 / 0 文件 / 超 1 GiB / 重复扩展名）一律拒绝。
    for drops in [
        serde_json::json!({"extensions": ["WAV"], "max_files": 1, "max_bytes": 1024}),
        serde_json::json!({"extensions": ["wav"], "max_files": 0, "max_bytes": 1024}),
        serde_json::json!({"extensions": ["wav"], "max_files": 1, "max_bytes": (1u64 << 30) + 1}),
        serde_json::json!({"extensions": ["wav", "wav"], "max_files": 1, "max_bytes": 1024}),
        serde_json::json!({"extensions": [], "max_files": 1, "max_bytes": 1024}),
    ] {
        let mut invalid = value.clone();
        invalid["contributions"]["workspaces"][0]["drops"] = drops;
        let manifest: PluginManifest = serde_json::from_value(invalid).unwrap();
        assert!(matches!(
            manifest.validate(),
            Err(ManifestError::InvalidField("contributions"))
        ));
    }
}

#[test]
fn v3_files_dialog_requires_storage_blob() {
    let mut value = v3_manifest();
    value["requested_permissions"].as_array_mut().unwrap().push(
        serde_json::json!({"permission": "files.dialog", "worker": "main", "optional": true}),
    );
    let without_blob: PluginManifest = serde_json::from_value(value.clone()).unwrap();
    assert!(matches!(
        without_blob.validate(),
        Err(ManifestError::InvalidField("requested_permissions"))
    ));

    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({"permission": "storage.blob", "worker": "main"}));
    let with_blob: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(with_blob.validate().is_ok());
    assert!(with_blob.has_capability("files.dialog"));
}

#[test]
fn v2_workspace_rejects_drops() {
    // v2 没有 storage.blob 通道，legacy workspaces 不接受拖放声明。
    let manifest: PluginManifest = serde_json::from_value(serde_json::json!({
        "schema_version": 2,
        "plugin_id": "example.workspace",
        "name": "Workspace",
        "version": "1.0.0",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["ui.workspace"],
        "workspaces": [{
            "id": "main",
            "title": "Main",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor",
            "drops": {"extensions": ["wav"], "max_files": 1, "max_bytes": 1024}
        }],
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {"payload/ui/index.html": "a".repeat(64)},
        "publisher": "Test",
        "signature": "x".repeat(40)
    }))
    .unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("workspaces"))
    ));
}
