use super::*;
use crate::commands::skills::db::{find_skill_by_name, upsert_skill, SkillRow};
use crate::storage::db::skill_ability_link::{
    insert_link, links_for_owner, SkillAbilityLink, ORIGIN_DECLARED, TARGET_KIND_CLI,
};
use crate::storage::db::skill_bundle::{
    assign_member, insert_bundle, SkillBundleMemberRecord, BUNDLE_KIND_DIRECTORY,
};

fn seed_skill(root: &Path, name: &str, enabled: bool) -> String {
    upsert_skill(
        root,
        SkillRow {
            name: name.to_string(),
            source: "upload".to_string(),
            source_path: format!("/skills/user/{name}"),
            ..Default::default()
        },
    )
    .unwrap();
    open_skill_conn(root)
        .unwrap()
        .execute(
            "UPDATE skill_registry SET enabled = ?2 WHERE name = ?1",
            params![name, enabled as i64],
        )
        .unwrap();
    find_skill_by_name(root, name).unwrap().unwrap().uuid
}

/// 合集 b1：成员 one（启用）、two（停用）；one 带一条 cli 关联。
fn seed_bundle(root: &Path) -> (String, String) {
    let one = seed_skill(root, "one", true);
    let two = seed_skill(root, "two", false);
    let conn = open_skill_conn(root).unwrap();
    insert_bundle(
        &conn,
        &SkillBundleRecord {
            bundle_id: "b1".into(),
            name: "pack".into(),
            kind: BUNDLE_KIND_DIRECTORY.into(),
            source_type: "local_directory".into(),
            source_ref: "/tmp/pack".into(),
            installed_at: 5,
            updated_at: 5,
        },
    )
    .unwrap();
    for (uuid, name) in [(&one, "one"), (&two, "two")] {
        assign_member(
            &conn,
            &SkillBundleMemberRecord {
                bundle_id: "b1".into(),
                skill_uuid: uuid.clone(),
                skill_name: name.into(),
            },
        )
        .unwrap();
    }
    insert_link(
        &conn,
        &SkillAbilityLink {
            owner_kind: OWNER_KIND_SKILL.into(),
            owner_id: one.clone(),
            target_kind: TARGET_KIND_CLI.into(),
            target_ref: "gh".into(),
            origin: ORIGIN_DECLARED.into(),
            created_at: 1,
        },
    )
    .unwrap();
    (one, two)
}

#[test]
fn summaries_count_enabled_members() {
    let root = tempfile::tempdir().unwrap();
    seed_bundle(root.path());
    let list = list_bundle_summaries(root.path()).unwrap();
    assert_eq!(list.len(), 1);
    let summary = &list[0];
    assert_eq!(summary.bundle_id, "b1");
    assert_eq!(summary.member_count, 2);
    assert_eq!(summary.enabled_count, 1);
    assert_eq!(summary.installed_at, 5);
    let names: Vec<&str> = summary
        .members
        .iter()
        .map(|m| m.skill_name.as_str())
        .collect();
    assert_eq!(names, ["one", "two"]);
    assert!(bundle_summary(root.path(), "missing").unwrap().is_none());
}

#[test]
fn set_members_enabled_updates_all_rows_in_one_tx() {
    let root = tempfile::tempdir().unwrap();
    seed_bundle(root.path());
    let names = set_members_enabled(root.path(), "b1", true, 9)
        .unwrap()
        .unwrap();
    assert_eq!(names, ["one", "two"]);
    let summary = bundle_summary(root.path(), "b1").unwrap().unwrap();
    assert_eq!(summary.enabled_count, 2);

    set_members_enabled(root.path(), "b1", false, 10).unwrap();
    let summary = bundle_summary(root.path(), "b1").unwrap().unwrap();
    assert_eq!(summary.enabled_count, 0);
    assert!(set_members_enabled(root.path(), "missing", true, 11)
        .unwrap()
        .is_none());
}

/// 企业下行成员的启用状态归企业安装记录：整组启停不动它，也不推送它的名字。
#[test]
fn set_members_enabled_skips_enterprise_managed_members() {
    let root = tempfile::tempdir().unwrap();
    seed_bundle(root.path());
    let conn = open_skill_conn(root.path()).unwrap();
    conn.execute(
        "UPDATE skill_registry SET source = 'enterprise_managed' WHERE name = 'two'",
        [],
    )
    .unwrap();
    drop(conn);
    let names = set_members_enabled(root.path(), "b1", true, 9)
        .unwrap()
        .unwrap();
    assert_eq!(names, ["one"]);
    assert!(
        !find_skill_by_name(root.path(), "two")
            .unwrap()
            .unwrap()
            .enabled
    );
}

#[test]
fn member_rows_tolerate_missing_registry_row() {
    let root = tempfile::tempdir().unwrap();
    let (one, _) = seed_bundle(root.path());
    open_skill_conn(root.path())
        .unwrap()
        .execute("DELETE FROM skill_registry WHERE name = 'two'", [])
        .unwrap();
    let rows = bundle_member_rows(root.path(), "b1").unwrap().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].skill_uuid, one);
    assert_eq!(rows[0].source_path.as_deref(), Some("/skills/user/one"));
    assert_eq!(rows[0].source.as_deref(), Some("upload"));
    assert!(rows[1].source_path.is_none());
    assert!(rows[1].source.is_none());
    assert!(bundle_member_rows(root.path(), "missing")
        .unwrap()
        .is_none());
}

#[test]
fn uninstall_registry_removes_rows_links_and_bundle() {
    let root = tempfile::tempdir().unwrap();
    let (one, _) = seed_bundle(root.path());
    let rows = bundle_member_rows(root.path(), "b1").unwrap().unwrap();
    commit_bundle_uninstall_registry(root.path(), "b1", &rows).unwrap();
    assert!(find_skill_by_name(root.path(), "one").unwrap().is_none());
    assert!(find_skill_by_name(root.path(), "two").unwrap().is_none());
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "b1").unwrap().is_none());
    assert!(members_of(&conn, "b1").unwrap().is_empty());
    assert!(links_for_owner(&conn, OWNER_KIND_SKILL, &one)
        .unwrap()
        .is_empty());
    drop(conn);
    // 幂等：再跑一次不报错。
    commit_bundle_uninstall_registry(root.path(), "b1", &rows).unwrap();
}
