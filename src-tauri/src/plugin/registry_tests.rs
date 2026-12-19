use super::{manifest::PluginManifest, registry::PluginRegistry};

fn optional_workspace_manifest(version: &str, include_blob: bool) -> PluginManifest {
    let mut permissions = vec![serde_json::json!({
        "permission": "storage.kv",
        "worker": "main",
        "optional": true
    })];
    if include_blob {
        permissions.push(serde_json::json!({
            "permission": "storage.blob",
            "worker": "main",
            "optional": true
        }));
    }
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": "example.optional-workspace",
        "name": "Optional Workspace",
        "version": version,
        "minimum_app_version": "0.3.7",
        "contributions": {
            "workspaces": [{
                "id": "main",
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor",
                "worker": "main"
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
        "requested_permissions": permissions,
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn two_workspace_optional_manifest() -> PluginManifest {
    let mut manifest = optional_workspace_manifest("1.0.0", false);
    let mut secondary = manifest
        .contributions
        .as_ref()
        .expect("contributions")
        .workspaces[0]
        .clone();
    secondary.id = "secondary".to_owned();
    secondary.title = "Secondary".to_owned();
    manifest
        .contributions
        .as_mut()
        .expect("contributions")
        .workspaces
        .push(secondary);
    manifest
}

fn required_blob_optional_dialog_manifest() -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": "example.blob-export",
        "name": "Blob Export",
        "version": "1.0.0",
        "minimum_app_version": "0.3.8",
        "contributions": {
            "workspaces": [{
                "id": "main",
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor",
                "worker": "main"
            }]
        },
        "workers": [{
            "id": "main",
            "entrypoint": "payload/worker/main.mjs",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": {
                "memory_mb": 64,
                "cpu_percent": 10,
                "max_inflight": 1
            },
            "execution_policy": "sandbox"
        }],
        "requested_permissions": [
            {
                "permission": "storage.blob",
                "worker": "main",
                "optional": false
            },
            {
                "permission": "files.dialog",
                "worker": "main",
                "optional": true
            }
        ],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn host_permissions_manifest(version: &str, include_network: bool) -> PluginManifest {
    let mut permissions = vec![serde_json::json!({
        "permission": "system.metrics.read",
        "worker": "host",
        "optional": false
    })];
    if include_network {
        permissions.push(serde_json::json!({
            "permission": "net.fetch",
            "worker": "host",
            "optional": true,
            "scope": {
                "domains": ["https://example.com"],
                "methods": ["GET"]
            }
        }));
    }
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": "example.host-grants",
        "name": "Host Grants",
        "version": version,
        "minimum_app_version": "0.3.8",
        "contributions": {
            "topbar_items": [{
                "id": "metrics",
                "side": "right",
                "label": "Metrics"
            }]
        },
        "requested_permissions": permissions,
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

#[test]
fn lifecycle_roundtrip() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest: PluginManifest = serde_json::from_value(serde_json::json!({
        "schema_version": 2,
        "plugin_id": "example.workspace",
        "name": "Workspace Plugin",
        "version": "1.0.0",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["ui.workspace"],
        "workspaces": [{
            "id": "main",
            "title": "Main",
            "entrypoint": "payload/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {"payload/index.html": "a".repeat(64)},
        "publisher": "Test",
        "signature": "x".repeat(40)
    }))
    .expect("manifest");
    registry
        .upsert(
            &manifest,
            "official",
            "disabled",
            "package-hash",
            &manifest.capabilities,
        )
        .expect("install");
    assert_eq!(
        registry.get(&manifest.plugin_id).unwrap().unwrap().status,
        "disabled"
    );
    assert!(registry.set_status(&manifest.plugin_id, "enabled").unwrap());

    registry.tombstone(&manifest.plugin_id).expect("tombstone");
    assert_eq!(
        registry.get(&manifest.plugin_id).unwrap().unwrap().status,
        "uninstalled"
    );
    registry.remove(&manifest.plugin_id).expect("uninstall");
    assert!(registry.get(&manifest.plugin_id).unwrap().is_none());
}

#[test]
fn workspace_optional_grants_default_preserve_and_revoke() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let first = optional_workspace_manifest("1.0.0", false);
    registry
        .upsert(
            &first,
            "developer",
            "disabled",
            "hash",
            &first.effective_permissions(),
        )
        .unwrap();
    registry
        .replace_workspace_permissions(&first, None)
        .unwrap();

    assert!(registry
        .workspace_permission_granted(&first.plugin_id, "main", "ui.workspace")
        .unwrap());
    assert!(!registry
        .workspace_permission_granted(&first.plugin_id, "main", "storage.kv")
        .unwrap());

    assert!(registry
        .set_optional_workspace_permission(&first.plugin_id, "main", "storage.kv", true)
        .unwrap());
    let upgraded = optional_workspace_manifest("2.0.0", true);
    registry
        .upsert(
            &upgraded,
            "developer",
            "disabled",
            "hash-2",
            &upgraded.effective_permissions(),
        )
        .unwrap();
    registry
        .replace_workspace_permissions(&upgraded, None)
        .unwrap();
    assert!(registry
        .workspace_permission_granted(&upgraded.plugin_id, "main", "storage.kv")
        .unwrap());
    assert!(!registry
        .workspace_permission_granted(&upgraded.plugin_id, "main", "storage.blob")
        .unwrap());

    registry
        .replace_workspace_permissions(&upgraded, Some(&[]))
        .unwrap();
    assert!(!registry
        .workspace_permission_granted(&upgraded.plugin_id, "main", "storage.kv")
        .unwrap());
    assert!(registry
        .get(&upgraded.plugin_id)
        .unwrap()
        .unwrap()
        .granted_permissions
        .contains(&"ui.workspace".to_owned()));
}

#[test]
fn host_required_is_granted_and_optional_upgrade_decisions_are_preserved() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let first = host_permissions_manifest("1.0.0", false);
    registry
        .upsert(
            &first,
            "developer",
            "disabled",
            "hash",
            &first.effective_permissions(),
        )
        .unwrap();
    registry.replace_host_permissions(&first, None).unwrap();
    assert!(registry
        .host_permission_granted(&first.plugin_id, "system.metrics.read")
        .unwrap());

    let upgraded = host_permissions_manifest("2.0.0", true);
    registry
        .upsert(
            &upgraded,
            "developer",
            "disabled",
            "hash-2",
            &upgraded.effective_permissions(),
        )
        .unwrap();
    registry.replace_host_permissions(&upgraded, None).unwrap();
    assert!(!registry
        .host_permission_granted(&upgraded.plugin_id, "net.fetch")
        .unwrap());
    assert!(registry
        .set_optional_host_permission(&upgraded.plugin_id, "net.fetch", true)
        .unwrap());

    let next = host_permissions_manifest("3.0.0", true);
    registry.replace_host_permissions(&next, None).unwrap();
    assert!(registry
        .host_permission_granted(&next.plugin_id, "net.fetch")
        .unwrap());
    assert!(!registry
        .set_optional_host_permission(&next.plugin_id, "system.metrics.read", false)
        .unwrap());
}

#[test]
fn existing_install_lazily_initializes_required_host_grants() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = host_permissions_manifest("1.0.0", true);
    registry
        .upsert(
            &manifest,
            "developer",
            "enabled",
            "hash",
            &manifest.effective_permissions(),
        )
        .unwrap();

    let grants = registry.list_host_permissions(&manifest.plugin_id).unwrap();
    assert!(grants
        .iter()
        .any(|grant| grant.permission == "system.metrics.read" && grant.granted));
    assert!(grants
        .iter()
        .any(|grant| grant.permission == "net.fetch" && !grant.granted));
}

mod permission_matrix;
