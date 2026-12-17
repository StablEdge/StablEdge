//! 窗口外观五项的缺省授予（用户 11-14）：调用方没给勾选结果、库里也没有这一键的旧记录时
//! 缺省授予；网页窗口两项与 autostart 不在此列；给了勾选结果（含空列表）或已有记录时照旧。
use super::super::*;
use crate::plugin::registry_permissions::{
    window_appearance::WINDOW_APPEARANCE_PERMISSIONS, PERMISSION_UI_WINDOW,
    PERMISSION_UI_WINDOW_ALWAYS_ON_TOP, PERMISSION_UI_WINDOW_AUTOSTART,
    PERMISSION_UI_WINDOW_HIDE_TASKBAR, PERMISSION_UI_WINDOW_POSITION,
    PERMISSION_UI_WINDOW_TRANSPARENT, PERMISSION_UI_WINDOW_WEB, PERMISSION_UI_WINDOW_WEB_ANY,
};

const WORKSPACE_ID: &str = "main";

const NOT_DEFAULT_GRANTED: &[&str] = &[
    PERMISSION_UI_WINDOW_WEB,
    PERMISSION_UI_WINDOW_WEB_ANY,
    PERMISSION_UI_WINDOW_AUTOSTART,
];

pub(super) fn window_manifest(version: &str, permissions: &[&str]) -> PluginManifest {
    let requested: Vec<serde_json::Value> = permissions
        .iter()
        .map(|permission| {
            serde_json::json!({
                "permission": permission,
                "worker": "main",
                "optional": true
            })
        })
        .collect();
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": "example.window-appearance",
        "name": "Window Appearance",
        "version": version,
        "minimum_app_version": "0.3.8",
        "contributions": {
            "workspaces": [{
                "id": WORKSPACE_ID,
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor",
                "worker": "main"
            }],
            "windows": [{
                "id": "float",
                "title": "Float",
                "workspace": WORKSPACE_ID,
                "size": { "width": 320, "height": 200 }
            }]
        },
        "workers": [{
            "id": "main",
            "entrypoint": "payload/workers/main.py",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": {
                "memory_mb": 128,
                "cpu_percent": 10,
                "max_inflight": 1
            },
            "execution_policy": "sandbox"
        }],
        "requested_permissions": requested,
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn all_window_permissions() -> Vec<&'static str> {
    WINDOW_APPEARANCE_PERMISSIONS
        .iter()
        .chain(NOT_DEFAULT_GRANTED.iter())
        .copied()
        .collect()
}

pub(super) fn install(
    registry: &PluginRegistry,
    manifest: &PluginManifest,
    selected: Option<&[String]>,
) {
    registry
        .upsert(
            manifest,
            "developer",
            "disabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();
    registry
        .replace_workspace_permissions(manifest, selected)
        .unwrap();
}

fn granted(registry: &PluginRegistry, manifest: &PluginManifest, permission: &str) -> bool {
    registry
        .workspace_permission_granted(&manifest.plugin_id, WORKSPACE_ID, permission)
        .unwrap()
}

#[test]
fn appearance_set_is_exactly_the_five_window_appearance_codes() {
    let mut codes = WINDOW_APPEARANCE_PERMISSIONS.to_vec();
    codes.sort_unstable();
    assert_eq!(
        codes,
        vec![
            PERMISSION_UI_WINDOW,
            PERMISSION_UI_WINDOW_ALWAYS_ON_TOP,
            PERMISSION_UI_WINDOW_HIDE_TASKBAR,
            PERMISSION_UI_WINDOW_POSITION,
            PERMISSION_UI_WINDOW_TRANSPARENT,
        ]
    );
}

#[test]
fn missing_selection_without_records_grants_only_the_appearance_permissions() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = window_manifest("1.0.0", &all_window_permissions());
    install(&registry, &manifest, None);

    for permission in WINDOW_APPEARANCE_PERMISSIONS {
        assert!(granted(&registry, &manifest, permission), "{permission}");
    }
    for permission in NOT_DEFAULT_GRANTED {
        assert!(!granted(&registry, &manifest, permission), "{permission}");
    }
}

#[test]
fn explicit_empty_selection_grants_no_optional_window_permission() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = window_manifest("1.0.0", &all_window_permissions());
    install(&registry, &manifest, Some(&[]));

    for permission in all_window_permissions() {
        assert!(!granted(&registry, &manifest, permission), "{permission}");
    }
}

#[test]
fn revoked_appearance_permission_stays_revoked_after_reinstall_without_selection() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let first = window_manifest("1.0.0", &all_window_permissions());
    install(&registry, &first, None);
    assert!(registry
        .set_optional_workspace_permission(
            &first.plugin_id,
            WORKSPACE_ID,
            PERMISSION_UI_WINDOW_TRANSPARENT,
            false,
        )
        .unwrap());
    assert!(registry
        .set_optional_workspace_permission(
            &first.plugin_id,
            WORKSPACE_ID,
            PERMISSION_UI_WINDOW_WEB,
            true,
        )
        .unwrap());

    let upgraded = window_manifest("2.0.0", &all_window_permissions());
    install(&registry, &upgraded, None);

    assert!(!granted(
        &registry,
        &upgraded,
        PERMISSION_UI_WINDOW_TRANSPARENT
    ));
    assert!(granted(&registry, &upgraded, PERMISSION_UI_WINDOW_WEB));
    assert!(granted(
        &registry,
        &upgraded,
        PERMISSION_UI_WINDOW_ALWAYS_ON_TOP
    ));
}

#[test]
fn unchecked_at_install_stays_unchecked_after_reinstall_without_selection() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let first = window_manifest("1.0.0", &all_window_permissions());
    let selected = vec![PERMISSION_UI_WINDOW.to_owned()];
    install(&registry, &first, Some(selected.as_slice()));
    assert!(!granted(
        &registry,
        &first,
        PERMISSION_UI_WINDOW_TRANSPARENT
    ));

    let upgraded = window_manifest("2.0.0", &all_window_permissions());
    install(&registry, &upgraded, None);

    assert!(granted(&registry, &upgraded, PERMISSION_UI_WINDOW));
    assert!(!granted(
        &registry,
        &upgraded,
        PERMISSION_UI_WINDOW_TRANSPARENT
    ));
}

#[test]
fn appearance_permission_added_by_an_upgrade_defaults_to_granted() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let first = window_manifest("1.0.0", &[PERMISSION_UI_WINDOW]);
    install(&registry, &first, Some(&[]));
    assert!(!granted(&registry, &first, PERMISSION_UI_WINDOW));

    let upgraded = window_manifest(
        "2.0.0",
        &[
            PERMISSION_UI_WINDOW,
            PERMISSION_UI_WINDOW_TRANSPARENT,
            PERMISSION_UI_WINDOW_AUTOSTART,
        ],
    );
    install(&registry, &upgraded, None);

    // 已有记录的键以记录为准；新增的外观项从没被选过，缺省授予；autostart 不在此列。
    assert!(!granted(&registry, &upgraded, PERMISSION_UI_WINDOW));
    assert!(granted(
        &registry,
        &upgraded,
        PERMISSION_UI_WINDOW_TRANSPARENT
    ));
    assert!(!granted(
        &registry,
        &upgraded,
        PERMISSION_UI_WINDOW_AUTOSTART
    ));
}
