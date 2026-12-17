//! Controlled read of installed package files: manifest `files` hash is the gate.
//!
//! Display-time reads are fail-soft (`None`); install time already ran the hard
//! checks. No caller may build package paths by hand — go through `layout`.

use sha2::{Digest, Sha256};
use std::path::Path;

use super::layout;
use super::registry::PluginRecord;

/// Reads `relative` (a manifest `files` key) out of the installed package.
///
/// Returns `None` when the path is not declared, the file is missing / oversized,
/// or its sha256 drifted from the signed manifest.
pub fn read_declared_file(
    record: &PluginRecord,
    plugin_root: &Path,
    relative: &str,
    max_bytes: u64,
) -> Option<Vec<u8>> {
    let normalized = relative.replace('\\', "/");
    let expected_hash = record.manifest.files.get(&normalized)?;
    let package =
        layout::package_version_dir(plugin_root, &record.plugin_id, &record.version).ok()?;
    let target = package.join(&normalized);
    let metadata = target.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > max_bytes {
        return None;
    }
    let bytes = std::fs::read(&target).ok()?;
    let actual = format!("{:x}", Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(expected_hash) {
        return None;
    }
    Some(bytes)
}

/// Resolves a `contributions.resources` entry to its declared package path,
/// enforcing the expected media type.
pub fn resource_path(
    record: &PluginRecord,
    resource_id: &str,
    expected_media_type: &str,
) -> Option<String> {
    let resource = record
        .manifest
        .contributions
        .as_ref()?
        .resources
        .iter()
        .find(|item| item.id == resource_id)?;
    if resource.media_type != expected_media_type {
        return None;
    }
    Some(resource.path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const RELATIVE: &str = "payload/resources/icon.png";

    fn record_with(files: &[(&str, &str)], resources: &str) -> PluginRecord {
        let files: serde_json::Map<String, serde_json::Value> = files
            .iter()
            .map(|(path, hash)| ((*path).to_string(), serde_json::json!(hash)))
            .collect();
        let manifest = serde_json::json!({
            "schema_version": 3,
            "plugin_id": "com.example.read",
            "name": "Read",
            "version": "1.0.0",
            "minimum_app_version": "0.3.7",
            "contributions": { "resources": serde_json::from_str::<serde_json::Value>(resources).unwrap() },
            "platforms": ["windows-x86_64"],
            "files": files,
            "publisher": "example",
            "signature": "sig"
        });
        PluginRecord {
            plugin_id: "com.example.read".into(),
            version: "1.0.0".into(),
            source: "package".into(),
            status: "enabled".into(),
            manifest: serde_json::from_value(manifest).expect("manifest"),
            permissions: Vec::new(),
            granted_permissions: Vec::new(),
            workspace_permissions: Vec::new(),
            host_permissions: Vec::new(),
            installed_at: 0,
            updated_at: 0,
            trust_level: crate::plugin::trust::TRUST_OFFICIAL.to_owned(),
            installed_by: None,
        }
    }

    fn write_payload(root: &Path, bytes: &[u8]) {
        let dir = root
            .join("com.example.read")
            .join("1.0.0")
            .join("payload")
            .join("resources");
        fs::create_dir_all(&dir).expect("mkdir");
        fs::write(dir.join("icon.png"), bytes).expect("write");
    }

    #[test]
    fn reads_a_declared_file_whose_hash_matches() {
        let temp = tempfile::tempdir().expect("tempdir");
        write_payload(temp.path(), b"payload-bytes");
        let hash = format!("{:x}", Sha256::digest(b"payload-bytes"));
        let record = record_with(&[(RELATIVE, &hash)], "[]");
        assert_eq!(
            read_declared_file(&record, temp.path(), RELATIVE, 1024),
            Some(b"payload-bytes".to_vec())
        );
    }

    #[test]
    fn refuses_a_file_whose_hash_drifted() {
        let temp = tempfile::tempdir().expect("tempdir");
        write_payload(temp.path(), b"tampered");
        let hash = format!("{:x}", Sha256::digest(b"payload-bytes"));
        let record = record_with(&[(RELATIVE, &hash)], "[]");
        assert_eq!(
            read_declared_file(&record, temp.path(), RELATIVE, 1024),
            None
        );
    }

    #[test]
    fn refuses_a_file_larger_than_the_cap() {
        let temp = tempfile::tempdir().expect("tempdir");
        write_payload(temp.path(), b"payload-bytes");
        let hash = format!("{:x}", Sha256::digest(b"payload-bytes"));
        let record = record_with(&[(RELATIVE, &hash)], "[]");
        assert_eq!(read_declared_file(&record, temp.path(), RELATIVE, 4), None);
    }

    #[test]
    fn refuses_an_undeclared_path() {
        let temp = tempfile::tempdir().expect("tempdir");
        write_payload(temp.path(), b"payload-bytes");
        let record = record_with(&[], "[]");
        assert_eq!(
            read_declared_file(&record, temp.path(), RELATIVE, 1024),
            None
        );
    }

    #[test]
    fn resource_path_enforces_media_type() {
        let resources =
            r#"[{"id":"app-icon","path":"payload/resources/icon.png","media_type":"image/png"}]"#;
        let record = record_with(&[(RELATIVE, "hash")], resources);
        assert_eq!(
            resource_path(&record, "app-icon", "image/png").as_deref(),
            Some(RELATIVE)
        );
        assert_eq!(resource_path(&record, "app-icon", "application/json"), None);
        assert_eq!(resource_path(&record, "missing", "image/png"), None);
    }
}
