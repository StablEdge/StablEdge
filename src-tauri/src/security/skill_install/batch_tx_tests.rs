use super::*;
use crate::commands::skills::db::{find_skill_by_name, upsert_skill, SkillRow};
use crate::storage::db::skill_bundle::{get_bundle, members_of, BUNDLE_KIND_DIRECTORY};

fn seed(root: &Path, name: &str, enabled: bool) -> String {
    upsert_skill(
        root,
        SkillRow {
            name: name.to_string(),
            source: "agent".to_string(),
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

fn plan(id: &str) -> BundlePlan {
    BundlePlan {
        bundle_id: id.to_string(),
        name: format!("pack-{id}"),
        kind: BUNDLE_KIND_DIRECTORY.to_string(),
        source_type: "local_directory".to_string(),
        source_ref: "/tmp/pack".to_string(),
    }
}

fn names(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| v.to_string()).collect()
}

#[test]
fn batch_without_bundle_only_writes_source() {
    let root = tempfile::tempdir().unwrap();
    seed(root.path(), "one", false);
    commit_batch_registry(root.path(), &names(&["one"]), None, 1).unwrap();
    let row = find_skill_by_name(root.path(), "one").unwrap().unwrap();
    assert_eq!(row.source, INSTALLED_SOURCE);
    assert!(!row.enabled);
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(all_members(&conn).unwrap().is_empty());
}

#[test]
fn batch_with_bundle_creates_bundle_and_enables_members() {
    let root = tempfile::tempdir().unwrap();
    seed(root.path(), "one", false);
    seed(root.path(), "two", true);
    commit_batch_registry(root.path(), &names(&["one", "two"]), Some(&plan("b1")), 7).unwrap();
    let conn = open_skill_conn(root.path()).unwrap();
    let bundle = get_bundle(&conn, "b1").unwrap().unwrap();
    assert_eq!(bundle.installed_at, 7);
    assert_eq!(bundle.source_ref, "/tmp/pack");
    assert_eq!(members_of(&conn, "b1").unwrap().len(), 2);
    for name in ["one", "two"] {
        assert!(
            find_skill_by_name(root.path(), name)
                .unwrap()
                .unwrap()
                .enabled
        );
    }
}

#[test]
fn batch_reassigns_member_and_drops_emptied_bundle() {
    let root = tempfile::tempdir().unwrap();
    seed(root.path(), "one", true);
    seed(root.path(), "two", true);
    commit_batch_registry(root.path(), &names(&["one"]), Some(&plan("old")), 1).unwrap();
    commit_batch_registry(root.path(), &names(&["one", "two"]), Some(&plan("new")), 2).unwrap();
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "old").unwrap().is_none());
    assert_eq!(members_of(&conn, "new").unwrap().len(), 2);
}

#[test]
fn batch_missing_skill_rolls_back_whole_transaction() {
    let root = tempfile::tempdir().unwrap();
    seed(root.path(), "one", false);
    let result =
        commit_batch_registry(root.path(), &names(&["one", "ghost"]), Some(&plan("b1")), 1);
    assert!(result.is_err());
    let row = find_skill_by_name(root.path(), "one").unwrap().unwrap();
    assert_eq!(row.source, "agent");
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "b1").unwrap().is_none());
}

#[test]
fn installed_index_maps_names_to_bundle() {
    let root = tempfile::tempdir().unwrap();
    seed(root.path(), "one", true);
    seed(root.path(), "two", true);
    commit_batch_registry(root.path(), &names(&["one"]), Some(&plan("b1")), 1).unwrap();
    let index = installed_index(root.path());
    assert_eq!(index.get("one"), Some(&Some("b1".to_string())));
    assert_eq!(index.get("two"), Some(&None));
    assert!(!index.contains_key("ghost"));
}
