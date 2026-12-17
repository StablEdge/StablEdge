use super::*;
use crate::plugin::manifest::{PluginEditorMode, PluginManifest};
use crate::plugin::workspace::package_check::seed_installed_entry;

const PLUGIN_ID: &str = "example.editor";
const ENTRY: &str = "payload/ui/index.html";

fn manifest() -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Editor Example",
        "version": "1.0.0",
        "minimum_app_version": "0.4.0",
        "contributions": {
            "workspaces": [{
                "id": "workspace",
                "title": "Workspace",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor"
            }],
            "editors": [{
                "id": "md",
                "title": "Markdown 预览",
                "workspace": "workspace",
                "extensions": ["md", "markdown"],
                "priority": "option",
                "mode": "readonly"
            }]
        },
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn service(grant_workspace: bool) -> (tempfile::TempDir, PluginWorkspaceService) {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("plugin"),
        root.path().join("plugindata"),
        root.path().to_path_buf(),
    );
    let mut manifest = manifest();
    seed_installed_entry(&root.path().join("plugin"), &mut manifest, ENTRY);
    service
        .registry
        .upsert(&manifest, "test", "enabled", "", &[])
        .expect("registry");
    let conn = crate::storage::db::open_user_db(root.path()).expect("db");
    conn.execute(
        "INSERT INTO plugin_permission(plugin_id,permission,scope_id,granted,granted_at) \
         VALUES(?1,'ui.workspace','workspace',?2,1)",
        rusqlite::params![PLUGIN_ID, grant_workspace],
    )
    .expect("grant");
    (root, service)
}

fn request(editor_id: &str) -> PluginEditorOpenRequest {
    PluginEditorOpenRequest {
        plugin_id: PLUGIN_ID.to_string(),
        editor_id: editor_id.to_string(),
        path: "C:/docs/readme.md".to_string(),
    }
}

fn document<'a>(bytes: &'a [u8], name: &'a str) -> PluginEditorDocumentInput<'a> {
    PluginEditorDocumentInput {
        path: std::path::PathBuf::from("C:/docs").join(name),
        bytes,
        display_name: name,
        fingerprint: crate::plugin::editor::write::DocumentFingerprint {
            size: bytes.len() as u64,
            modified: None,
            sha256: [0; 32],
        },
    }
}

#[test]
fn opens_editor_session_with_document_blob_and_releases_it_on_close() {
    let (_root, service) = service(true);
    let session = service
        .open_editor_surface(&request("md"), document(b"# Hello", "readme.md"), 4000)
        .expect("open");
    assert_eq!(session.workspace_id, "workspace");
    assert_eq!(session.mode, PluginEditorMode::Readonly);
    assert_eq!(session.display_name, "readme.md");
    assert_eq!(session.document.media_type, "text/plain");
    assert!(!session.url.contains("readme"));
    let blob_id = session.document.blob_id.clone();
    let (_, bytes) = service
        .blob_bytes_for_instance(&session.instance_id, &blob_id)
        .expect("document readable through session");
    assert_eq!(bytes, b"# Hello");

    service.close(&session.instance_id);
    assert!(service
        .editor_documents
        .read()
        .unwrap()
        .get(&session.instance_id)
        .is_none());
    let conn = crate::storage::db::open_user_db(&service.user_root()).expect("db");
    let rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM plugin_blob WHERE blob_id=?1",
            [&blob_id],
            |row| row.get(0),
        )
        .expect("count");
    assert_eq!(rows, 0);
}

#[test]
fn worker_cannot_read_editor_document_blob() {
    let (_root, service) = service(true);
    let session = service
        .open_editor_surface(&request("md"), document(b"# Hello", "readme.md"), 4000)
        .expect("open");
    let blob_id = session.document.blob_id.clone();
    assert!(service.is_any_editor_document_blob(&blob_id));
    assert!(!service.is_any_editor_document_blob("0123456789abcdef0123456789abcdef"));
    assert!(matches!(
        service.worker_blob_read(PLUGIN_ID, "sync", &blob_id, 0, 5),
        Err(PluginWorkspaceError::NotFound)
    ));
    service.close(&session.instance_id);
    assert!(!service.is_any_editor_document_blob(&blob_id));
}

#[test]
fn editor_document_check_fails_closed_when_lock_is_poisoned() {
    let (_root, service) = service(true);
    let documents = &service.editor_documents;
    let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _guard = documents.write().expect("lock");
        panic!("poison editor documents lock");
    }));
    assert!(poisoned.is_err());
    assert!(documents.is_poisoned());
    assert!(service.is_any_editor_document_blob("0123456789abcdef0123456789abcdef"));
}

#[test]
fn rejects_undeclared_extension_and_unknown_editor() {
    let (_root, service) = service(true);
    assert!(matches!(
        service.open_editor_surface(&request("md"), document(b"text", "notes.txt"), 4000),
        Err(PluginEditorError::ExtensionNotDeclared)
    ));
    assert!(matches!(
        service.open_editor_surface(&request("missing"), document(b"# x", "a.md"), 4000),
        Err(PluginEditorError::Unavailable)
    ));
}

#[test]
fn rejects_editor_when_workspace_permission_is_not_granted() {
    let (_root, service) = service(false);
    assert!(matches!(
        service.open_editor_surface(&request("md"), document(b"# x", "a.md"), 4000),
        Err(PluginEditorError::Workspace(
            PluginWorkspaceError::PermissionDenied
        ))
    ));
}

#[test]
fn rejects_binary_document_outside_media_whitelist() {
    let (_root, service) = service(true);
    assert!(matches!(
        service.open_editor_surface(&request("md"), document(&[0xff, 0xfe, 0x00], "a.md"), 4000),
        Err(PluginEditorError::DocumentUnsupported)
    ));
}

#[test]
fn document_extension_is_lowercase_without_dot() {
    assert_eq!(document_extension("README.MD"), "md");
    assert_eq!(document_extension("Makefile"), "");
}
