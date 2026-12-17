//! 功力包读写：整包保存与读回、成员顺序、覆盖保存不留旧成员、同名查找、置顶排序、删包连成员。

use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

const PACK_A: &str = "pack-a";
const PACK_B: &str = "pack-b";

fn member(kind: &str, target: &str) -> PowerPackMember {
    PowerPackMember {
        kind: kind.to_string(),
        target: target.to_string(),
        title: target.to_string(),
        install_hint: None,
    }
}

fn pack(id: &str, name: &str, updated_at: i64, members: Vec<PowerPackMember>) -> PowerPack {
    PowerPack {
        pack_id: id.to_string(),
        name: name.to_string(),
        icon: None,
        description: String::new(),
        version: 1,
        source: PACK_SOURCE_USER.to_string(),
        source_ref: None,
        is_private: false,
        pinned: false,
        created_at: 1,
        updated_at,
        members,
    }
}

fn fresh() -> (tempfile::TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    (dir, conn)
}

#[test]
fn save_then_get_keeps_member_order() {
    let (_dir, conn) = fresh();
    let members = vec![
        member("skill", "docx"),
        member("cli", "gh"),
        member("mcp_server", "fs"),
    ];
    save_pack(&conn, &pack(PACK_A, "写周报", 1, members.clone())).unwrap();
    let loaded = get_pack(&conn, PACK_A).unwrap().unwrap();
    assert_eq!(loaded.members, members);
    assert_eq!(loaded.name, "写周报");
}

#[test]
fn saving_again_replaces_members_and_keeps_created_at() {
    let (_dir, conn) = fresh();
    save_pack(&conn, &pack(PACK_A, "A", 1, vec![member("skill", "docx")])).unwrap();
    let mut next = pack(PACK_A, "A2", 2, vec![member("cli", "gh")]);
    next.created_at = 99;
    next.version = 2;
    save_pack(&conn, &next).unwrap();
    let loaded = get_pack(&conn, PACK_A).unwrap().unwrap();
    assert_eq!(loaded.members, vec![member("cli", "gh")]);
    assert_eq!(loaded.created_at, 1, "upsert keeps the original created_at");
    assert_eq!(loaded.version, 2);
}

#[test]
fn name_lookup_ignores_case_and_self() {
    let (_dir, conn) = fresh();
    save_pack(&conn, &pack(PACK_A, "Weekly", 1, vec![])).unwrap();
    assert_eq!(
        pack_id_named(&conn, " weekly ", None).unwrap().as_deref(),
        Some(PACK_A)
    );
    assert_eq!(pack_id_named(&conn, "weekly", Some(PACK_A)).unwrap(), None);
}

#[test]
fn pinned_pack_lists_first_without_touching_version() {
    let (_dir, conn) = fresh();
    save_pack(&conn, &pack(PACK_A, "A", 1, vec![])).unwrap();
    save_pack(&conn, &pack(PACK_B, "B", 2, vec![])).unwrap();
    assert_eq!(list_packs(&conn).unwrap()[0].pack_id, PACK_B);
    assert!(set_pinned(&conn, PACK_A, true).unwrap());
    let listed = list_packs(&conn).unwrap();
    assert_eq!(listed[0].pack_id, PACK_A);
    assert_eq!(listed[0].version, 1);
}

#[test]
fn delete_removes_members_too() {
    let (_dir, conn) = fresh();
    save_pack(&conn, &pack(PACK_A, "A", 1, vec![member("skill", "docx")])).unwrap();
    assert!(delete_pack(&conn, PACK_A).unwrap());
    assert!(get_pack(&conn, PACK_A).unwrap().is_none());
    let left: i64 = conn
        .query_row("SELECT COUNT(*) FROM power_pack_member", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(left, 0);
    assert!(!delete_pack(&conn, PACK_A).unwrap());
}
