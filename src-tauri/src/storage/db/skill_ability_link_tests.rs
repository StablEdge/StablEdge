use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn link(owner_id: &str, kind: &str, target: &str, origin: &str) -> SkillAbilityLink {
    SkillAbilityLink {
        owner_kind: OWNER_KIND_SKILL.into(),
        owner_id: owner_id.into(),
        target_kind: kind.into(),
        target_ref: target.into(),
        origin: origin.into(),
        created_at: 1,
    }
}

#[test]
fn insert_is_idempotent_and_never_downgrades_manual() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert!(insert_link(&conn, &link("u1", TARGET_KIND_CLI, "gh", ORIGIN_MANUAL)).unwrap());
    assert!(!insert_link(&conn, &link("u1", TARGET_KIND_CLI, "gh", ORIGIN_DECLARED)).unwrap());
    let rows = links_for_owner(&conn, OWNER_KIND_SKILL, "u1").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].origin, ORIGIN_MANUAL);
}

#[test]
fn target_lookup_spans_owners() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_link(&conn, &link("u1", TARGET_KIND_CLI, "gh", ORIGIN_DECLARED)).unwrap();
    insert_link(&conn, &link("u2", TARGET_KIND_CLI, "gh", ORIGIN_DECLARED)).unwrap();
    insert_link(&conn, &link("u2", TARGET_KIND_MCP, "gh", ORIGIN_DECLARED)).unwrap();
    let owners: Vec<String> = links_for_target(&conn, TARGET_KIND_CLI, "gh")
        .unwrap()
        .into_iter()
        .map(|l| l.owner_id)
        .collect();
    assert_eq!(owners, vec!["u1", "u2"]);
    assert_eq!(
        links_for_target(&conn, TARGET_KIND_MCP, "gh")
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        links_for_owner_kind(&conn, OWNER_KIND_SKILL).unwrap().len(),
        3
    );
}

/// 卸载 owner 时删除其全部关联；目标被删（CLI 卸载）不经这里，关联保留。
#[test]
fn delete_for_owner_only_touches_that_owner() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_link(&conn, &link("u1", TARGET_KIND_CLI, "gh", ORIGIN_DECLARED)).unwrap();
    insert_link(&conn, &link("u1", TARGET_KIND_MCP, "fs", ORIGIN_MANUAL)).unwrap();
    insert_link(&conn, &link("u2", TARGET_KIND_CLI, "gh", ORIGIN_DECLARED)).unwrap();
    assert_eq!(
        delete_links_for_owner(&conn, OWNER_KIND_SKILL, "u1").unwrap(),
        2
    );
    assert!(links_for_owner(&conn, OWNER_KIND_SKILL, "u1")
        .unwrap()
        .is_empty());
    assert_eq!(
        links_for_owner(&conn, OWNER_KIND_SKILL, "u2")
            .unwrap()
            .len(),
        1
    );
    let owners = owners_with_links(&conn, OWNER_KIND_SKILL).unwrap();
    assert!(owners.contains("u2") && !owners.contains("u1"));
}

#[test]
fn none_sentinel_is_never_a_lookup_target() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_link(
        &conn,
        &link("u1", TARGET_KIND_NONE, NONE_TARGET_REF, ORIGIN_DECLARED),
    )
    .unwrap();
    assert!(links_for_target(&conn, TARGET_KIND_NONE, NONE_TARGET_REF)
        .unwrap()
        .is_empty());
    // 哨兵仍算「已判定」，补写据此跳过。
    assert!(owners_with_links(&conn, OWNER_KIND_SKILL)
        .unwrap()
        .contains("u1"));
}

#[test]
fn declared_cleanup_keeps_manual_and_single_delete_works() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_link(&conn, &link("u1", TARGET_KIND_CLI, "gh", ORIGIN_DECLARED)).unwrap();
    insert_link(&conn, &link("u1", TARGET_KIND_MCP, "fs", ORIGIN_MANUAL)).unwrap();
    assert_eq!(
        delete_declared_links_for_owner(&conn, OWNER_KIND_SKILL, "u1").unwrap(),
        1
    );
    assert!(delete_link(&conn, OWNER_KIND_SKILL, "u1", TARGET_KIND_MCP, "fs").unwrap());
    assert!(!delete_link(&conn, OWNER_KIND_SKILL, "u1", TARGET_KIND_MCP, "fs").unwrap());
}
