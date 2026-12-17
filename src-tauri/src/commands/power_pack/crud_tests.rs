//! 保存草稿的规则：新建从版本 1 起、更新版本加一并保留来源与创建时间、导入包编辑后仍是导入包、
//! 私有标记 0.4.5 恒为 false、重名检查。

use super::*;
use crate::commands::power_pack::codes::POWER_PACK_INVALID;
use crate::storage::db::open_user_db;
use crate::storage::db::power_pack::{save_pack, PACK_SOURCE_IMPORTED};
use tempfile::tempdir;

const NEW_ID: &str = "new-id";
const NOW: i64 = 500;

fn member(target: &str) -> PowerPackMember {
    PowerPackMember {
        kind: "skill".to_string(),
        target: target.to_string(),
        title: String::new(),
        install_hint: None,
    }
}

fn draft(name: &str) -> PowerPackDraft {
    PowerPackDraft {
        pack_id: None,
        name: name.to_string(),
        icon: None,
        description: String::new(),
        members: vec![member("docx")],
    }
}

fn created(name: &str) -> PowerPack {
    apply_draft(None, draft(name), 1, "p1".to_string()).unwrap()
}

#[test]
fn new_pack_starts_at_version_one_as_user_source() {
    let pack = apply_draft(None, draft(" 周报 "), NOW, NEW_ID.to_string()).unwrap();
    assert_eq!(pack.pack_id, NEW_ID);
    assert_eq!(pack.name, "周报");
    assert_eq!(pack.version, 1);
    assert_eq!(pack.source, PACK_SOURCE_USER);
    assert!(!pack.is_private);
    assert_eq!((pack.created_at, pack.updated_at), (NOW, NOW));
}

#[test]
fn update_bumps_version_and_keeps_identity() {
    let mut previous = created("A");
    previous.pinned = true;
    let next = apply_draft(Some(previous), draft("B"), NOW, NEW_ID.to_string()).unwrap();
    assert_eq!(next.pack_id, "p1");
    assert_eq!(next.version, 2);
    assert_eq!(next.created_at, 1);
    assert_eq!(next.updated_at, NOW);
    assert!(next.pinned, "pin state survives an edit");
}

#[test]
fn imported_pack_stays_imported_after_edit_and_drops_private_flag() {
    let mut previous = created("A");
    previous.source = PACK_SOURCE_IMPORTED.to_string();
    // 旧数据或手工改库留下的私有标记：0.4.5 不锁、不保留。
    previous.is_private = true;
    let next = apply_draft(Some(previous), draft("A"), NOW, NEW_ID.to_string()).unwrap();
    assert!(!next.is_private);
    assert_eq!(next.source, PACK_SOURCE_IMPORTED);
}

#[test]
fn invalid_draft_is_rejected_before_any_write() {
    let mut bad = draft("A");
    bad.members = vec![member("  ")];
    let error = apply_draft(None, bad, NOW, NEW_ID.to_string()).unwrap_err();
    assert_eq!(error.code, POWER_PACK_INVALID);
}

#[test]
fn name_must_be_free_except_for_the_pack_itself() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let pack = created("Weekly");
    save_pack(&conn, &pack).unwrap();
    assert_eq!(
        ensure_name_free(&conn, "weekly", None).unwrap_err().code,
        POWER_PACK_NAME_TAKEN
    );
    ensure_name_free(&conn, "weekly", Some("p1")).unwrap();
    ensure_name_free(&conn, "Monthly", None).unwrap();
}
