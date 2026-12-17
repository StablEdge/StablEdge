use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::skill_ability_link::{
    insert_link, links_for_owner, SkillAbilityLink, OWNER_KIND_BUNDLE, OWNER_KIND_SKILL,
    SKILL_ABILITY_LINK_COLUMNS, TABLE_SKILL_ABILITY_LINK, TARGET_KIND_CLI,
};
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use tempfile::tempdir;

const PREVIOUS_VERSION: &str = "63";

fn bundle(id: &str, name: &str, at: i64) -> SkillBundleRecord {
    SkillBundleRecord {
        bundle_id: id.into(),
        name: name.into(),
        kind: BUNDLE_KIND_DIRECTORY.into(),
        source_type: "local_directory".into(),
        source_ref: String::new(),
        installed_at: at,
        updated_at: at,
    }
}

fn member(bundle_id: &str, uuid: &str) -> SkillBundleMemberRecord {
    SkillBundleMemberRecord {
        bundle_id: bundle_id.into(),
        skill_uuid: uuid.into(),
        skill_name: format!("skill-{uuid}"),
    }
}

fn link(owner_kind: &str, owner_id: &str, target: &str) -> SkillAbilityLink {
    SkillAbilityLink {
        owner_kind: owner_kind.into(),
        owner_id: owner_id.into(),
        target_kind: TARGET_KIND_CLI.into(),
        target_ref: target.into(),
        origin: crate::storage::db::skill_ability_link::ORIGIN_DECLARED.into(),
        created_at: 1,
    }
}

fn columns(conn: &Connection, table: &str) -> Vec<String> {
    conn.prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([table], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

/// v64 紧接 v63；「最高一步」守护在 v68 的
/// `power_pack_version_tests::power_pack_is_the_latest_user_schema_step`。
#[test]
fn skill_bundle_follows_thread_error_notice() {
    assert_eq!(
        SCHEMA_VERSION_SKILL_BUNDLE,
        crate::storage::db::thread_error_notice::SCHEMA_VERSION_THREAD_ERROR_NOTICE + 1
    );
}

#[test]
fn migration_upgrades_a_v63_database() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&format!(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '{PREVIOUS_VERSION}');"
    ))
    .unwrap();
    migrate_v63_to_v64(&conn).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_SKILL_BUNDLE
    );
    assert_eq!(columns(&conn, TABLE_SKILL_BUNDLE), SKILL_BUNDLE_COLUMNS);
    assert_eq!(
        columns(&conn, TABLE_SKILL_BUNDLE_MEMBER),
        SKILL_BUNDLE_MEMBER_COLUMNS
    );
    assert_eq!(
        columns(&conn, TABLE_SKILL_ABILITY_LINK),
        SKILL_ABILITY_LINK_COLUMNS
    );
}

/// 审查重点 1：连续跑两次不报错、已有数据不变。
#[test]
fn migration_runs_twice_without_error_and_keeps_data() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    insert_bundle(&conn, &bundle("b1", "Pack", 10)).unwrap();
    assign_member(&conn, &member("b1", "u1")).unwrap();
    insert_link(&conn, &link(OWNER_KIND_SKILL, "u1", "gh")).unwrap();

    migrate_v63_to_v64(&conn).unwrap();
    migrate_v63_to_v64(&conn).unwrap();

    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_SKILL_BUNDLE
    );
    assert_eq!(
        get_bundle(&conn, "b1").unwrap(),
        Some(bundle("b1", "Pack", 10))
    );
    assert_eq!(members_of(&conn, "b1").unwrap(), vec![member("b1", "u1")]);
    assert_eq!(
        links_for_owner(&conn, OWNER_KIND_SKILL, "u1")
            .unwrap()
            .len(),
        1
    );
    assert_eq!(count(&conn, TABLE_SKILL_BUNDLE), 1);
    assert_eq!(count(&conn, TABLE_SKILL_BUNDLE_MEMBER), 1);
    assert_eq!(count(&conn, TABLE_SKILL_ABILITY_LINK), 1);

    drop(conn);
    let reopened = open_user_db(dir.path()).unwrap();
    assert_eq!(count(&reopened, TABLE_SKILL_BUNDLE), 1);
}

#[test]
fn schema_contract_passes_after_migration_and_fails_when_index_missing() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    verify_schema(&conn).unwrap();
    conn.execute_batch(&format!("DROP INDEX {INDEX_SKILL_BUNDLE_MEMBER_BUNDLE};"))
        .unwrap();
    let error = verify_schema(&conn).unwrap_err().to_string();
    assert!(error.contains(INDEX_SKILL_BUNDLE_MEMBER_BUNDLE), "{error}");
}

#[test]
fn assign_member_moves_skill_and_drops_empty_old_bundle() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_bundle(&conn, &bundle("old", "Old", 1)).unwrap();
    insert_bundle(&conn, &bundle("new", "New", 2)).unwrap();
    insert_link(&conn, &link(OWNER_KIND_BUNDLE, "old", "gh")).unwrap();
    assert_eq!(assign_member(&conn, &member("old", "u1")).unwrap(), None);

    let moved = assign_member(&conn, &member("new", "u1")).unwrap();

    assert_eq!(moved.as_deref(), Some("old"));
    assert!(get_bundle(&conn, "old").unwrap().is_none());
    assert!(links_for_owner(&conn, OWNER_KIND_BUNDLE, "old")
        .unwrap()
        .is_empty());
    assert_eq!(
        bundle_of_skill(&conn, "u1").unwrap().as_deref(),
        Some("new")
    );
}

#[test]
fn remove_member_deletes_bundle_when_last_member_leaves() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_bundle(&conn, &bundle("b1", "Pack", 1)).unwrap();
    assign_member(&conn, &member("b1", "u1")).unwrap();
    assign_member(&conn, &member("b1", "u2")).unwrap();

    assert_eq!(remove_member(&conn, "u1").unwrap().as_deref(), Some("b1"));
    assert!(get_bundle(&conn, "b1").unwrap().is_some());
    assert_eq!(remove_member(&conn, "u2").unwrap().as_deref(), Some("b1"));
    assert!(get_bundle(&conn, "b1").unwrap().is_none());
    assert_eq!(remove_member(&conn, "ghost").unwrap(), None);
}

#[test]
fn delete_bundle_removes_members_and_bundle_links() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_bundle(&conn, &bundle("b1", "Pack", 1)).unwrap();
    assign_member(&conn, &member("b1", "u1")).unwrap();
    insert_link(&conn, &link(OWNER_KIND_BUNDLE, "b1", "gh")).unwrap();

    assert!(delete_bundle(&conn, "b1").unwrap());

    assert!(all_members(&conn).unwrap().is_empty());
    assert!(links_for_owner(&conn, OWNER_KIND_BUNDLE, "b1")
        .unwrap()
        .is_empty());
    assert!(!delete_bundle(&conn, "b1").unwrap());
}

#[test]
fn list_and_touch_bundles() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_bundle(&conn, &bundle("b2", "Second", 20)).unwrap();
    insert_bundle(&conn, &bundle("b1", "First", 10)).unwrap();
    let ids: Vec<String> = list_bundles(&conn)
        .unwrap()
        .into_iter()
        .map(|b| b.bundle_id)
        .collect();
    assert_eq!(ids, vec!["b1", "b2"]);
    assert!(touch_bundle(&conn, "b1", 99).unwrap());
    assert_eq!(get_bundle(&conn, "b1").unwrap().unwrap().updated_at, 99);
    assert!(!touch_bundle(&conn, "ghost", 1).unwrap());
}
