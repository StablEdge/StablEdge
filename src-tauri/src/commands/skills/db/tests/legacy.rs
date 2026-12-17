use super::*;
use tempfile::tempdir;

/// 遗留 skills.json 存在时：首次打开导入全部行并归档。
#[test]
fn legacy_skills_json_imported_once_and_archived() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let legacy = serde_json::json!([
        { "name": "old-a", "description": "a", "use_count": 7 },
        { "name": "old-b", "description": "b", "enabled": false }
    ]);
    std::fs::write(root.join("skills.json"), legacy.to_string()).unwrap();
    std::fs::write(root.join("skills.json.lock"), b"").unwrap();
    let skills = list_skills(root).expect("list after import");
    assert_eq!(skills.len(), 2);
    let a = skills.iter().find(|s| s.name == "old-a").unwrap();
    assert_eq!(a.use_count, 7);
    assert!(a.id > 0, "import must assign id");
    assert!(!a.uuid.is_empty(), "import must assign uuid");
    assert!(
        !root.join("skills.json").exists(),
        "source must be archived"
    );
    assert!(root.join("skills.json.migrated").exists());
    assert!(!root.join("skills.json.lock").exists());
    // 再次打开：无 skills.json → no-op，不重复导入。
    let again = list_skills(root).expect("list again");
    assert_eq!(again.len(), 2);
}

/// 导入不覆盖 DB 已有同名行（DB 是新真源）。
#[test]
fn legacy_import_does_not_clobber_db_rows() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let db_row = upsert_skill(root, mk_row("dup")).unwrap();
    {
        let conn = open_skill_conn(root).unwrap();
        conn.execute(
            "UPDATE skill_registry SET use_count = 42 WHERE name = 'dup'",
            [],
        )
        .unwrap();
    }
    let legacy = serde_json::json!([{ "name": "dup", "description": "stale", "use_count": 0 }]);
    std::fs::write(root.join("skills.json"), legacy.to_string()).unwrap();
    {
        let conn = open_skill_conn(root).unwrap();
        super::super::legacy_import::import_legacy_skills_json(&conn, root);
    }
    let skills = list_skills(root).unwrap();
    let dup = skills.iter().find(|s| s.name == "dup").unwrap();
    assert_eq!(dup.use_count, 42, "INSERT OR IGNORE must keep DB row");
    assert_eq!(dup.uuid, db_row.uuid);
}

/// 坏 JSON：归档为 .corrupt，不阻塞 DB 使用。
#[test]
fn corrupt_legacy_json_archived() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("skills.json"), b"{ not json ").unwrap();
    let skills = list_skills(root).expect("list must still work");
    assert!(skills.is_empty());
    assert!(root.join("skills.json.corrupt").exists());
    assert!(!root.join("skills.json").exists());
}
