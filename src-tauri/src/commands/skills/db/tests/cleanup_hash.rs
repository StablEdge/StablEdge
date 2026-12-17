use super::*;
use tempfile::tempdir;

/// marketplace 孤儿清理：不在远端列表的 marketplace 行被删，local 行不受影响。
#[test]
fn marketplace_orphan_cleanup() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut mp = mk_row("mp-skill");
    mp.source = "marketplace".to_string();
    mp.uid = "uid-1".to_string();
    mp.source_path = "/tmp/mp-skill".to_string();
    upsert_skill(root, mp).unwrap();
    upsert_skill(root, mk_row("local-skill")).unwrap();
    let remote: std::collections::HashSet<String> = std::collections::HashSet::new();
    let (removed, paths) = remove_marketplace_orphans(root, &remote).unwrap();
    assert_eq!(removed, 1);
    assert_eq!(paths, vec!["/tmp/mp-skill".to_string()]);
    let names: Vec<String> = list_skills(root)
        .unwrap()
        .into_iter()
        .map(|s| s.name)
        .collect();
    assert_eq!(names, vec!["local-skill".to_string()]);
}

/// sidecar stale 清理：不在 keep 集的 local/builtin 行被删，marketplace 保留。
#[test]
fn stale_sidecar_cleanup_preserves_marketplace() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("kept")).unwrap();
    upsert_skill(root, mk_row("gone")).unwrap();
    let mut mp = mk_row("mp");
    mp.source = "marketplace".to_string();
    mp.uid = "uid-mp".to_string();
    upsert_skill(root, mp).unwrap();
    let keep: std::collections::HashSet<String> = ["kept".to_string()].into_iter().collect();
    let removed = remove_stale_sidecar_rows(root, &keep).unwrap();
    assert_eq!(removed, 1);
    let mut names: Vec<String> = list_skills(root)
        .unwrap()
        .into_iter()
        .map(|s| s.name)
        .collect();
    names.sort();
    assert_eq!(names, vec!["kept".to_string(), "mp".to_string()]);
}

#[test]
fn compute_dir_hash_matches_cross_language_fixture() {
    let dir = tempdir().unwrap();
    let skill_dir = dir.path().join("skill");
    std::fs::create_dir_all(&skill_dir).unwrap();
    write_fixture(&skill_dir);
    assert_eq!(compute_dir_hash(&skill_dir.to_string_lossy()), FIXTURE_HASH);
}

/// 宿主读得到目录时，`dir_hash` 用宿主算的值，忽略调用方传入的（可能失真的）值。
#[test]
fn upsert_prefers_host_computed_hash_over_incoming() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let skill_dir = root.join("host-skill");
    std::fs::create_dir_all(&skill_dir).unwrap();
    write_fixture(&skill_dir);
    let mut row = mk_row("host-skill");
    row.source_path = skill_dir.to_string_lossy().to_string();
    row.dir_hash = "sidecar-provided-should-be-ignored".to_string();
    let merged = upsert_skill(root, row).unwrap();
    assert_eq!(merged.dir_hash, FIXTURE_HASH);
}

/// 宿主读不到 `source_path`（模拟打包后 embedded builtin）时，回退用
/// 调用方（sidecar）传入的 `dir_hash`，保证装载 skill 也有内容 hash。
#[test]
fn upsert_falls_back_to_incoming_hash_when_source_unreadable() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut row = mk_row("bundled-builtin");
    row.is_builtin = true;
    row.source = "builtin".to_string();
    // 指向不存在的目录 → compute_dir_hash 返回空 → 触发回退。
    row.source_path = root
        .join("nonexistent-bundle-path")
        .to_string_lossy()
        .to_string();
    row.dir_hash = FIXTURE_HASH.to_string();
    let merged = upsert_skill(root, row).unwrap();
    assert_eq!(merged.dir_hash, FIXTURE_HASH);
    // 落库后 list 也应带上该 hash。
    let listed = list_skills(root)
        .unwrap()
        .into_iter()
        .find(|s| s.name == "bundled-builtin")
        .unwrap();
    assert_eq!(listed.dir_hash, FIXTURE_HASH);
}

/// 目录还在、只是 sidecar 没能解析出来（frontmatter 改坏）：行不删，写 `sync_error`，
/// `uuid` / `enabled` 保留；目录真没了才删行。
#[test]
fn stale_sidecar_cleanup_marks_rows_whose_dir_still_exists() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let broken_dir = dir.path().join("skills").join("broken");
    std::fs::create_dir_all(&broken_dir).unwrap();
    std::fs::write(broken_dir.join("SKILL.md"), "---\nname: [unclosed\n---\n").unwrap();
    let mut broken = mk_row("broken");
    broken.source = "upload".to_string();
    broken.source_path = broken_dir.to_string_lossy().to_string();
    let broken = upsert_skill(root, broken).unwrap();
    {
        let conn = open_skill_conn(root).unwrap();
        conn.execute(
            "UPDATE skill_registry SET enabled = 0 WHERE name = 'broken'",
            [],
        )
        .unwrap();
    }
    let mut gone = mk_row("gone");
    gone.source = "upload".to_string();
    gone.source_path = dir
        .path()
        .join("skills")
        .join("gone")
        .to_string_lossy()
        .to_string();
    upsert_skill(root, gone).unwrap();

    let keep: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut diagnostics = std::collections::HashMap::new();
    diagnostics.insert(
        broken_dir.to_string_lossy().to_string(),
        "SKILL_MD_YAML_INVALID: bad yaml".to_string(),
    );
    let removed = remove_stale_sidecar_rows_with_diagnostics(root, &keep, &diagnostics).unwrap();
    assert_eq!(removed, 1, "只有目录消失的行被删");

    let rows = list_skills(root).unwrap();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row.name, "broken");
    assert_eq!(row.uuid, broken.uuid);
    assert!(!row.enabled, "enabled 不被清理动作改写");
    assert_eq!(row.sync_error, "SKILL_MD_YAML_INVALID: bad yaml");

    // 没有具体诊断时退回通用标记。
    let removed =
        remove_stale_sidecar_rows_with_diagnostics(root, &keep, &Default::default()).unwrap();
    assert_eq!(removed, 0);
    let row = list_skills(root).unwrap().remove(0);
    assert_eq!(row.sync_error, SYNC_ERROR_NOT_DISCOVERED);
}
