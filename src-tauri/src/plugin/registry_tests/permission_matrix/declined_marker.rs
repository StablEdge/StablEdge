//! 可选权限的「用户明确拒绝」标记（`plugin_permission.declined`）：界面据此不再预勾窗口外观项，
//! 所以标记只能来自用户的操作（设置里撤销、安装对话框里取消缺省勾上的外观项），并且要撑过升级
//! 重装与回滚快照。
use super::super::*;
use super::window_appearance_defaults::{install, window_manifest};
use crate::plugin::registry_permissions::{
    window_appearance::WINDOW_APPEARANCE_PERMISSIONS, PluginWorkspacePermissionState,
    PERMISSION_UI_WINDOW, PERMISSION_UI_WINDOW_AUTOSTART, PERMISSION_UI_WINDOW_TRANSPARENT,
    PERMISSION_UI_WINDOW_WEB, PERMISSION_UI_WINDOW_WEB_ANY,
};
use crate::plugin::registry_permissions_tx::{optional_permission_value, PermissionValue};

const WORKSPACE_ID: &str = "main";
const PERMISSION_STORAGE_KV: &str = "storage.kv";

/// 对话框里不缺省勾上的可选项：没勾不代表用户拒绝，不留标记。
const NOT_PRESELECTED: &[&str] = &[
    PERMISSION_UI_WINDOW_WEB,
    PERMISSION_UI_WINDOW_WEB_ANY,
    PERMISSION_UI_WINDOW_AUTOSTART,
    PERMISSION_STORAGE_KV,
];

const GRANTED: PermissionValue = PermissionValue {
    granted: true,
    declined: false,
};
const DECLINED: PermissionValue = PermissionValue {
    granted: false,
    declined: true,
};
const NOT_GRANTED: PermissionValue = PermissionValue {
    granted: false,
    declined: false,
};

fn every_permission() -> Vec<&'static str> {
    WINDOW_APPEARANCE_PERMISSIONS
        .iter()
        .chain(NOT_PRESELECTED.iter())
        .copied()
        .collect()
}

fn state(
    registry: &PluginRegistry,
    manifest: &PluginManifest,
    permission: &str,
) -> PermissionValue {
    let record = registry.get(&manifest.plugin_id).unwrap().unwrap();
    let state = record
        .workspace_permissions
        .iter()
        .find(|state| state.workspace_id == WORKSPACE_ID && state.permission == permission)
        .unwrap_or_else(|| panic!("missing {permission}"));
    PermissionValue {
        granted: state.granted,
        declined: state.declined,
    }
}

fn set(registry: &PluginRegistry, manifest: &PluginManifest, permission: &str, granted: bool) {
    assert!(registry
        .set_optional_workspace_permission(&manifest.plugin_id, WORKSPACE_ID, permission, granted)
        .unwrap());
}

#[test]
fn revoking_marks_declined_and_granting_again_clears_it() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = window_manifest("1.0.0", &every_permission());
    install(&registry, &manifest, None);
    assert_eq!(
        state(&registry, &manifest, PERMISSION_UI_WINDOW_TRANSPARENT),
        GRANTED
    );

    set(
        &registry,
        &manifest,
        PERMISSION_UI_WINDOW_TRANSPARENT,
        false,
    );
    set(&registry, &manifest, PERMISSION_STORAGE_KV, false);
    assert_eq!(
        state(&registry, &manifest, PERMISSION_UI_WINDOW_TRANSPARENT),
        DECLINED
    );
    assert_eq!(state(&registry, &manifest, PERMISSION_STORAGE_KV), DECLINED);

    set(&registry, &manifest, PERMISSION_UI_WINDOW_TRANSPARENT, true);
    assert_eq!(
        state(&registry, &manifest, PERMISSION_UI_WINDOW_TRANSPARENT),
        GRANTED
    );
}

#[test]
fn install_dialog_marks_only_unchecked_appearance_permissions() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = window_manifest("1.0.0", &every_permission());
    let selected = vec![PERMISSION_UI_WINDOW.to_owned()];
    install(&registry, &manifest, Some(selected.as_slice()));

    assert_eq!(state(&registry, &manifest, PERMISSION_UI_WINDOW), GRANTED);
    for permission in WINDOW_APPEARANCE_PERMISSIONS {
        if *permission != PERMISSION_UI_WINDOW {
            assert_eq!(
                state(&registry, &manifest, permission),
                DECLINED,
                "{permission}"
            );
        }
    }
    for permission in NOT_PRESELECTED {
        assert_eq!(
            state(&registry, &manifest, permission),
            NOT_GRANTED,
            "{permission}"
        );
    }
}

#[test]
fn install_dialog_keeps_marks_of_other_optional_permissions_until_checked() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = window_manifest("1.0.0", &every_permission());
    install(&registry, &manifest, None);
    set(&registry, &manifest, PERMISSION_STORAGE_KV, false);

    install(&registry, &manifest, Some(&[]));
    assert_eq!(state(&registry, &manifest, PERMISSION_STORAGE_KV), DECLINED);

    let selected = vec![PERMISSION_STORAGE_KV.to_owned()];
    install(&registry, &manifest, Some(selected.as_slice()));
    assert_eq!(state(&registry, &manifest, PERMISSION_STORAGE_KV), GRANTED);
}

#[test]
fn reinstall_without_selection_keeps_marks_and_new_appearance_items_stay_unmarked() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let first = window_manifest("1.0.0", &[PERMISSION_UI_WINDOW, PERMISSION_STORAGE_KV]);
    install(&registry, &first, Some(&[]));
    assert_eq!(state(&registry, &first, PERMISSION_UI_WINDOW), DECLINED);

    let upgraded = window_manifest(
        "2.0.0",
        &[
            PERMISSION_UI_WINDOW,
            PERMISSION_UI_WINDOW_TRANSPARENT,
            PERMISSION_STORAGE_KV,
        ],
    );
    install(&registry, &upgraded, None);

    assert_eq!(state(&registry, &upgraded, PERMISSION_UI_WINDOW), DECLINED);
    assert_eq!(
        state(&registry, &upgraded, PERMISSION_UI_WINDOW_TRANSPARENT),
        GRANTED
    );
    assert_eq!(
        state(&registry, &upgraded, PERMISSION_STORAGE_KV),
        NOT_GRANTED
    );
}

#[test]
fn rollback_snapshot_brings_the_marks_back() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = window_manifest("1.0.0", &every_permission());
    install(&registry, &manifest, Some(&[]));
    let snapshot = registry
        .get(&manifest.plugin_id)
        .unwrap()
        .unwrap()
        .workspace_permissions;

    let everything: Vec<String> = every_permission().into_iter().map(str::to_owned).collect();
    install(&registry, &manifest, Some(everything.as_slice()));
    assert_eq!(
        state(&registry, &manifest, PERMISSION_UI_WINDOW_TRANSPARENT),
        GRANTED
    );

    registry
        .restore_workspace_permission_states(&manifest.plugin_id, &snapshot)
        .unwrap();
    let restored = registry.get(&manifest.plugin_id).unwrap().unwrap();
    assert_eq!(restored.workspace_permissions, snapshot);
    assert_eq!(
        state(&registry, &manifest, PERMISSION_UI_WINDOW_TRANSPARENT),
        DECLINED
    );
}

#[test]
fn optional_value_rules() {
    let checked = vec![
        PERMISSION_UI_WINDOW.to_owned(),
        PERMISSION_STORAGE_KV.to_owned(),
    ];
    let checked = Some(checked.as_slice());
    let empty: Option<&[String]> = Some(&[]);
    let appearance = PERMISSION_UI_WINDOW;
    let other = PERMISSION_STORAGE_KV;

    assert_eq!(
        optional_permission_value(appearance, checked, Some(DECLINED)),
        GRANTED
    );
    assert_eq!(
        optional_permission_value(other, checked, Some(DECLINED)),
        GRANTED
    );
    assert_eq!(optional_permission_value(appearance, empty, None), DECLINED);
    assert_eq!(optional_permission_value(other, empty, None), NOT_GRANTED);
    assert_eq!(
        optional_permission_value(other, empty, Some(DECLINED)),
        DECLINED
    );
    assert_eq!(
        optional_permission_value(other, empty, Some(GRANTED)),
        NOT_GRANTED
    );
    assert_eq!(optional_permission_value(appearance, None, None), GRANTED);
    assert_eq!(optional_permission_value(other, None, None), NOT_GRANTED);
    assert_eq!(
        optional_permission_value(appearance, None, Some(DECLINED)),
        DECLINED
    );
    assert_eq!(
        optional_permission_value(other, None, Some(GRANTED)),
        GRANTED
    );
}

#[test]
fn snapshots_without_the_field_read_as_not_declined() {
    let state: PluginWorkspacePermissionState = serde_json::from_value(serde_json::json!({
        "workspace_id": WORKSPACE_ID,
        "permission": PERMISSION_UI_WINDOW,
        "granted": false
    }))
    .expect("legacy state");
    assert!(!state.declined);
}
