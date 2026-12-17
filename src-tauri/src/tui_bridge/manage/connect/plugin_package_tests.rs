use serde_json::json;

use super::*;
use crate::plugin::host_permissions::{
    HOST_PERMISSION_NET_FETCH, HOST_PERMISSION_SYSTEM_METRICS_READ,
};

const PACKAGE_NAME: &str = "sample.seplugin";
const PACKAGE_BYTES: &[u8] = b"not a real package, only bytes to hash";

fn write_package(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path
}

fn assert_invalid(result: Result<PathBuf, BridgeError>) {
    let error = result.unwrap_err();
    assert_eq!(error.code, codes::PLUGIN_PACKAGE_INVALID);
    assert!(error.detail.extra.contains_key(fields::PATH));
}

#[test]
fn relative_path_is_rejected() {
    assert_invalid(checked_path(PACKAGE_NAME));
}

#[test]
fn wrong_extension_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = write_package(dir.path(), "sample.zip", PACKAGE_BYTES);
    assert_invalid(checked_path(path.to_str().unwrap()));
}

#[test]
fn missing_file_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(PACKAGE_NAME);
    assert_invalid(checked_path(path.to_str().unwrap()));
}

#[test]
fn directory_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(PACKAGE_NAME);
    std::fs::create_dir(&path).unwrap();
    assert_invalid(checked_path(path.to_str().unwrap()));
}

#[test]
fn plain_file_with_upper_case_extension_is_accepted() {
    let dir = tempfile::tempdir().unwrap();
    let path = write_package(dir.path(), "SAMPLE.SEPLUGIN", PACKAGE_BYTES);
    let checked = checked_path(path.to_str().unwrap()).unwrap();
    assert_eq!(checked, std::fs::canonicalize(&path).unwrap());
    assert_eq!(
        read_checked(&checked, path.to_str().unwrap()).unwrap(),
        PACKAGE_BYTES
    );
}

#[cfg(unix)]
fn make_link(target: &Path, link: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

/// Windows 上建符号链接要开发者模式或管理员；建不出来就跳过这一条。
#[cfg(windows)]
fn make_link(target: &Path, link: &Path) -> bool {
    std::os::windows::fs::symlink_file(target, link).is_ok()
}

#[test]
fn symlink_is_not_followed() {
    let dir = tempfile::tempdir().unwrap();
    let target = write_package(dir.path(), "real.seplugin", PACKAGE_BYTES);
    let link = dir.path().join(PACKAGE_NAME);
    if !make_link(&target, &link) {
        return;
    }
    assert_invalid(checked_path(link.to_str().unwrap()));
}

#[cfg(unix)]
fn make_dir_link(target: &Path, link: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

#[cfg(windows)]
fn make_dir_link(target: &Path, link: &Path) -> bool {
    std::os::windows::fs::symlink_dir(target, link).is_ok()
}

/// 中间段是链接时照常解析，但绑定的是真实路径；链接改指向后同一个原始路径对不上预览。
#[test]
fn parent_link_binds_the_real_path() {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real");
    let other = dir.path().join("other");
    std::fs::create_dir(&real).unwrap();
    std::fs::create_dir(&other).unwrap();
    write_package(&real, PACKAGE_NAME, PACKAGE_BYTES);
    write_package(&other, PACKAGE_NAME, PACKAGE_BYTES);
    let link = dir.path().join("via");
    if !make_dir_link(&real, &link) {
        return;
    }
    let raw = link.join(PACKAGE_NAME);
    let first = checked_path(raw.to_str().unwrap()).unwrap();
    assert_eq!(
        first,
        std::fs::canonicalize(real.join(PACKAGE_NAME)).unwrap()
    );
    let id = remember(first, PACKAGE_BYTES);
    std::fs::remove_dir(&link)
        .or_else(|_| std::fs::remove_file(&link))
        .unwrap();
    if !make_dir_link(&other, &link) {
        return;
    }
    let second = checked_path(raw.to_str().unwrap()).unwrap();
    assert_eq!(
        verify(&id, &second, PACKAGE_BYTES).unwrap_err().code,
        codes::MANAGE_STALE
    );
}

#[test]
fn remembered_preview_verifies_same_bytes_and_path() {
    let dir = tempfile::tempdir().unwrap();
    let path = write_package(dir.path(), PACKAGE_NAME, PACKAGE_BYTES);
    let id = remember(path.clone(), PACKAGE_BYTES);
    assert!(verify(&id, &path, PACKAGE_BYTES).is_ok());
    forget(&id);
    assert_eq!(
        verify(&id, &path, PACKAGE_BYTES).unwrap_err().code,
        codes::MANAGE_STALE
    );
}

#[test]
fn changed_bytes_or_path_is_stale() {
    let dir = tempfile::tempdir().unwrap();
    let path = write_package(dir.path(), PACKAGE_NAME, PACKAGE_BYTES);
    let id = remember(path.clone(), PACKAGE_BYTES);
    let swapped = verify(&id, &path, b"swapped after preview").unwrap_err();
    assert_eq!(swapped.code, codes::MANAGE_STALE);
    let moved = verify(&id, &dir.path().join("other.seplugin"), PACKAGE_BYTES).unwrap_err();
    assert_eq!(moved.code, codes::MANAGE_STALE);
    forget(&id);
}

#[test]
fn unknown_preview_id_is_stale() {
    let path = PathBuf::from(PACKAGE_NAME);
    let error = verify("no-such-preview", &path, PACKAGE_BYTES).unwrap_err();
    assert_eq!(error.code, codes::MANAGE_STALE);
    assert_eq!(error.detail.message_key.as_deref(), Some(keys::STALE));
}

#[test]
fn optional_grants_default_to_none_granted() {
    assert!(grant_selection(&json!({})).unwrap().is_empty());
    assert!(
        grant_selection(&json!({ "granted_optional_permissions": null }))
            .unwrap()
            .is_empty()
    );
    let error = grant_selection(&json!({ "granted_optional_permissions": "all" })).unwrap_err();
    assert_eq!(error.code, crate::tui_bridge::protocol::codes::BAD_REQUEST);
}

fn unsigned_manifest() -> PluginManifest {
    serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": "example.package-preview",
        "name": "Package Preview",
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "requested_permissions": [{
            "permission": HOST_PERMISSION_SYSTEM_METRICS_READ,
            "worker": HOST_WORKER_ID,
            "optional": false
        }, {
            "permission": HOST_PERMISSION_NET_FETCH,
            "worker": HOST_WORKER_ID,
            "optional": true,
            "scope": { "domains": ["https://example.com"], "methods": ["GET"] }
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .unwrap()
}

#[test]
fn unsigned_manifest_is_reported_as_unsigned() {
    let manifest = unsigned_manifest();
    assert_eq!(signature_kind(&manifest), SIGNATURE_UNSIGNED);
    assert!(trusted_workers(&manifest).is_empty());
}

#[test]
fn permissions_are_split_and_host_ones_carry_worker() {
    let view = permissions_view(&unsigned_manifest());
    assert_eq!(
        view["required"],
        json!([{ "permission": HOST_PERMISSION_SYSTEM_METRICS_READ, "worker": HOST_WORKER_ID }])
    );
    assert_eq!(
        view["optional"],
        json!([{ "permission": HOST_PERMISSION_NET_FETCH, "worker": HOST_WORKER_ID }])
    );
}
