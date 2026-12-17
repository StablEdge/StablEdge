use base64::Engine;

use super::*;
use crate::plugin::editor::write::DocumentFingerprint;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::workspace::package_check::seed_installed_entry;
use crate::plugin::workspace::{PluginEditorDocumentInput, PluginEditorOpenRequest};
use crate::security::user_config::{AccessScope, UserConfig};

const PLUGIN_ID: &str = "example.editor";

fn manifest(mode: &str) -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Editor Example",
        "version": "1.0.0",
        "minimum_app_version": "0.4.0",
        "requested_permissions": [
            {"permission": "editor.write_document", "worker": "host", "optional": true}
        ],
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
                "title": "Markdown",
                "workspace": "workspace",
                "extensions": ["md"],
                "priority": "option",
                "mode": mode
            }]
        },
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

struct Fixture {
    root: tempfile::TempDir,
    service: PluginWorkspaceService,
    guard: FileSecurityGuard,
}

fn fixture(mode: &str, grant_write: bool) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("plugin"),
        root.path().join("plugindata"),
        root.path().to_path_buf(),
    );
    let mut manifest = manifest(mode);
    seed_installed_entry(
        &root.path().join("plugin"),
        &mut manifest,
        "payload/ui/index.html",
    );
    service
        .registry
        .upsert(&manifest, "test", "enabled", "", &[])
        .expect("registry");
    let conn = crate::storage::db::open_user_db(root.path()).expect("db");
    for (permission, granted) in [
        ("ui.workspace", true),
        (PERMISSION_EDITOR_WRITE_DOCUMENT, grant_write),
    ] {
        conn.execute(
            "INSERT INTO plugin_permission(plugin_id,permission,scope_id,granted,granted_at) \
             VALUES(?1,?2,'workspace',?3,1)",
            rusqlite::params![PLUGIN_ID, permission, granted],
        )
        .expect("grant");
    }
    let mut config = UserConfig::default_config(root.path());
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = root.path().join("kb");
    std::fs::create_dir_all(&config.knowledge_base_path).expect("kb");
    let mut guard =
        FileSecurityGuard::new(&config, root.path(), &root.path().join("conversations"));
    guard.set_workspace_runtime(root.path().join("projects"), None, true);
    Fixture {
        root,
        service,
        guard,
    }
}

/// 在 `path` 写入初始内容并以编辑器打开，返回实例 id。
fn open(fixture: &Fixture, path: &std::path::Path, content: &[u8]) -> String {
    std::fs::write(path, content).expect("seed");
    let fingerprint = DocumentFingerprint::of(path, content).expect("fingerprint");
    let request = PluginEditorOpenRequest {
        plugin_id: PLUGIN_ID.to_string(),
        editor_id: "md".to_string(),
        path: path.to_string_lossy().to_string(),
    };
    fixture
        .service
        .open_editor_surface(
            &request,
            PluginEditorDocumentInput {
                path: path.to_path_buf(),
                bytes: content,
                display_name: "doc.md",
                fingerprint,
            },
            4000,
        )
        .expect("open")
        .instance_id
}

fn kb_document(fixture: &Fixture) -> std::path::PathBuf {
    let raw = fixture.root.path().join("kb").join("doc.md");
    std::fs::write(&raw, b"seed").expect("seed");
    fixture
        .guard
        .validate_path(raw.to_str().unwrap())
        .expect("kb path allowed")
}

fn save(fixture: &Fixture, instance_id: &str, bytes: &[u8], last: bool) -> SaveResult {
    fixture.service.save_editor_chunk(
        &PluginEditorSaveRequest {
            instance_id: instance_id.to_string(),
            chunk_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
            last,
        },
        &fixture.guard,
    )
}

type SaveResult = Result<PluginEditorSaveResult, PluginEditorError>;

#[test]
fn readwrite_editor_with_grant_writes_chunks_to_bound_file() {
    let fixture = fixture("readwrite", true);
    let path = kb_document(&fixture);
    let instance = open(&fixture, &path, b"# old");
    let first = save(&fixture, &instance, b"# new ", false).expect("chunk");
    assert!(!first.saved);
    let done = save(&fixture, &instance, b"content", true).expect("save");
    assert!(done.saved);
    assert_eq!(std::fs::read(&path).unwrap(), b"# new content");
    // 指纹随写回更新，连续保存不会被判冲突。
    save(&fixture, &instance, b"# again", true).expect("second save");
    assert_eq!(std::fs::read(&path).unwrap(), b"# again");
}

#[test]
fn save_without_write_grant_is_denied() {
    let fixture = fixture("readwrite", false);
    let path = kb_document(&fixture);
    let instance = open(&fixture, &path, b"# old");
    assert!(matches!(
        save(&fixture, &instance, b"# new", true),
        Err(PluginEditorError::WriteDenied)
    ));
    assert_eq!(std::fs::read(&path).unwrap(), b"# old");
}

#[test]
fn readonly_editor_cannot_write_even_with_grant() {
    let fixture = fixture("readonly", true);
    let path = kb_document(&fixture);
    let instance = open(&fixture, &path, b"# old");
    assert!(matches!(
        save(&fixture, &instance, b"# new", true),
        Err(PluginEditorError::WriteDenied)
    ));
}

#[test]
fn save_rejects_file_changed_since_open() {
    let fixture = fixture("readwrite", true);
    let path = kb_document(&fixture);
    let instance = open(&fixture, &path, b"# old");
    std::fs::write(&path, b"# edited by agent").expect("external write");
    assert!(matches!(
        save(&fixture, &instance, b"# plugin", true),
        Err(PluginEditorError::WriteConflict)
    ));
    assert_eq!(std::fs::read(&path).unwrap(), b"# edited by agent");
}

#[test]
fn save_rejects_bound_path_outside_guard_scope() {
    let fixture = fixture("readwrite", true);
    let outside = tempfile::tempdir().expect("outside");
    let path = outside.path().join("doc.md");
    let instance = open(&fixture, &path, b"# old");
    assert!(matches!(
        save(&fixture, &instance, b"# new", true),
        Err(PluginEditorError::PathDenied)
    ));
    assert_eq!(std::fs::read(&path).unwrap(), b"# old");
}

#[test]
fn save_rejects_unknown_or_closed_instance() {
    let fixture = fixture("readwrite", true);
    let path = kb_document(&fixture);
    let instance = open(&fixture, &path, b"# old");
    fixture.service.close(&instance);
    assert!(save(&fixture, &instance, b"# new", true).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"# old");
}
