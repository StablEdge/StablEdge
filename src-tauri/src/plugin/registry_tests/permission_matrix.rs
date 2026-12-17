use super::*;

mod declined_marker;
mod window_appearance_defaults;

#[test]
fn plugin_record_keeps_per_workspace_matrix_and_aggregates_any_grant() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = two_workspace_optional_manifest();
    registry
        .upsert(
            &manifest,
            "developer",
            "disabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();
    registry
        .replace_workspace_permissions(&manifest, Some(&[]))
        .unwrap();
    assert!(registry
        .set_optional_workspace_permission(&manifest.plugin_id, "main", "storage.kv", true)
        .unwrap());

    let record = registry.get(&manifest.plugin_id).unwrap().unwrap();
    assert!(record.workspace_permissions.iter().any(|state| {
        state.workspace_id == "main" && state.permission == "storage.kv" && state.granted
    }));
    assert!(record.workspace_permissions.iter().any(|state| {
        state.workspace_id == "secondary" && state.permission == "storage.kv" && !state.granted
    }));
    assert_eq!(
        record
            .granted_permissions
            .iter()
            .filter(|permission| permission.as_str() == "storage.kv")
            .count(),
        1
    );

    let listed = registry.list().unwrap();
    let listed_record = listed
        .iter()
        .find(|record| record.plugin_id == manifest.plugin_id)
        .unwrap();
    assert_eq!(
        listed_record.workspace_permissions,
        record.workspace_permissions
    );
    assert_eq!(
        listed_record.granted_permissions,
        record.granted_permissions
    );

    registry.tombstone(&manifest.plugin_id).unwrap();
    registry
        .upsert(
            &manifest,
            "developer",
            "disabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();
    registry
        .restore_workspace_permission_states(&manifest.plugin_id, &record.workspace_permissions)
        .unwrap();
    let restored = registry.get(&manifest.plugin_id).unwrap().unwrap();
    assert_eq!(restored.workspace_permissions, record.workspace_permissions);
    assert_eq!(restored.granted_permissions, record.granted_permissions);
}

#[test]
fn runtime_grant_changes_only_optional_workspace_permissions() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = optional_workspace_manifest("1.0.0", false);
    registry
        .upsert(
            &manifest,
            "developer",
            "disabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();
    registry
        .replace_workspace_permissions(&manifest, None)
        .unwrap();

    assert!(!registry
        .set_optional_workspace_permission(&manifest.plugin_id, "main", "ui.workspace", false)
        .unwrap());
    assert!(!registry
        .set_optional_workspace_permission(&manifest.plugin_id, "main", "net.fetch", true)
        .unwrap());
}

#[test]
fn required_blob_stays_granted_while_optional_dialog_can_be_granted_later() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = required_blob_optional_dialog_manifest();
    registry
        .upsert(
            &manifest,
            "developer",
            "disabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();

    registry
        .replace_workspace_permissions(&manifest, Some(&[]))
        .unwrap();
    let denied = registry
        .list_workspace_permissions(&manifest.plugin_id, "main")
        .unwrap();
    assert!(denied
        .iter()
        .any(|grant| grant.permission == "storage.blob" && grant.granted));
    assert!(denied
        .iter()
        .any(|grant| grant.permission == "files.dialog" && !grant.granted));

    assert!(registry
        .set_optional_workspace_permission(&manifest.plugin_id, "main", "files.dialog", true)
        .unwrap());
    let granted = registry
        .list_workspace_permissions(&manifest.plugin_id, "main")
        .unwrap();
    assert!(granted
        .iter()
        .any(|grant| grant.permission == "storage.blob" && grant.granted));
    assert!(granted
        .iter()
        .any(|grant| grant.permission == "files.dialog" && grant.granted));
}
