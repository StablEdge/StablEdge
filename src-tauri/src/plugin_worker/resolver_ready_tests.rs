//! 插件平台 #6：启用插件时，必需服务装了但没启用也要拦下，并写明是哪个服务。

use rusqlite::params;
use tempfile::TempDir;

use super::{required_services_ready, resolve_manifest_services};
use crate::storage::db::user_schema::open_user_db;

const PLUGIN_ID: &str = "example.plugin";
const PLUGIN_VERSION: &str = "1.0.0";
const OCR: &str = "example.ocr";
const OCR_VERSION: &str = "1.5.0";
const OCR_MAJOR: u32 = 1;
const TRANSLATE: &str = "example.translate";
const OPTIONAL: &str = "example.optional";

fn insert_service(root: &TempDir, service_id: &str, status: &str) {
    let conn = open_user_db(root.path()).expect("db");
    conn.execute(
        "INSERT INTO global_worker_service (
            service_id, version, api_major, status, package_path,
            manifest_json, installed_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, '', '{}', 1, 1)",
        params![service_id, OCR_VERSION, OCR_MAJOR, status],
    )
    .expect("service row");
}

fn set_service_status(root: &TempDir, service_id: &str, status: &str) {
    let conn = open_user_db(root.path()).expect("db");
    conn.execute(
        "UPDATE global_worker_service SET status=?2 WHERE service_id=?1",
        params![service_id, status],
    )
    .expect("status");
}

/// 必需 OCR、必需 translate、可选 optional，都挂在同一个 Worker 上。
fn resolve(root: &TempDir) {
    let requirement = |service_id: &str, optional: bool| {
        serde_json::json!({
            "service_id": service_id,
            "version": "^1.0",
            "worker": "default",
            "optional": optional
        })
    };
    let manifest = serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "version": PLUGIN_VERSION,
        "workers": [{"id": "default"}],
        "required_services": [
            requirement(OCR, false),
            requirement(TRANSLATE, false),
            requirement(OPTIONAL, true),
        ]
    });
    resolve_manifest_services(root.path(), &manifest).expect("resolve");
}

fn ready(root: &TempDir) -> Result<(), String> {
    required_services_ready(root.path(), PLUGIN_ID, PLUGIN_VERSION)
}

#[test]
fn installed_but_disabled_required_service_blocks_and_is_named() {
    let root = tempfile::tempdir().expect("root");
    insert_service(&root, OCR, "installed_disabled");
    insert_service(&root, TRANSLATE, "enabled");
    resolve(&root);
    let message = ready(&root).expect_err("blocked");
    assert!(message.contains("已安装但未启用"), "{message}");
    assert!(message.contains(OCR), "{message}");
    assert!(message.contains(OCR_VERSION), "{message}");
    assert!(!message.contains(TRANSLATE), "{message}");
    assert!(!message.contains(OPTIONAL), "可选服务不拦：{message}");
}

#[test]
fn enabling_the_service_unblocks_without_reinstalling_the_plugin() {
    let root = tempfile::tempdir().expect("root");
    insert_service(&root, OCR, "installed_disabled");
    insert_service(&root, TRANSLATE, "enabled");
    resolve(&root);
    assert!(ready(&root).is_err());
    set_service_status(&root, OCR, "enabled");
    assert_eq!(ready(&root), Ok(()));
}

#[test]
fn quarantined_service_counts_as_not_enabled() {
    let root = tempfile::tempdir().expect("root");
    insert_service(&root, OCR, "enabled");
    insert_service(&root, TRANSLATE, "enabled");
    resolve(&root);
    assert_eq!(ready(&root), Ok(()));
    set_service_status(&root, OCR, "quarantined");
    let message = ready(&root).expect_err("blocked");
    assert!(message.contains(OCR), "{message}");
}

#[test]
fn missing_and_disabled_services_are_both_listed() {
    let root = tempfile::tempdir().expect("root");
    insert_service(&root, OCR, "installed_disabled");
    resolve(&root);
    let message = ready(&root).expect_err("blocked");
    assert!(message.contains("未安装或版本不满足"), "{message}");
    assert!(message.contains(TRANSLATE), "{message}");
    assert!(message.contains("已安装但未启用"), "{message}");
    assert!(message.contains(OCR), "{message}");
}
