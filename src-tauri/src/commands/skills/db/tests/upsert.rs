use super::*;
use tempfile::tempdir;

/// 首次 upsert 分配 id / uuid / created_at；再次 upsert 保留本地字段。
#[test]
fn upsert_assigns_and_preserves_local_fields() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let first = upsert_skill(root, mk_row("alpha")).expect("first upsert");
    assert_eq!(first.id, 1);
    assert!(!first.uuid.is_empty());
    assert!(first.created_at > 0);
    {
        let conn = open_skill_conn(root).unwrap();
        conn.execute(
            "UPDATE skill_registry SET use_count = 5, custom_name = '我的技能' WHERE name = 'alpha'",
            [],
        )
        .unwrap();
    }
    let second = upsert_skill(root, mk_row("alpha")).expect("second upsert");
    assert_eq!(second.id, first.id);
    assert_eq!(second.uuid, first.uuid);
    assert_eq!(second.created_at, first.created_at);
    assert_eq!(second.use_count, 5);
    assert_eq!(second.custom_name, "我的技能");
}

#[test]
fn disabled_skill_stays_disabled_across_registry_upsert() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let first = upsert_skill(root, mk_row("disabled-skill")).expect("first upsert");
    assert!(first.enabled, "new skills default to enabled");
    let conn = open_skill_conn(root).unwrap();
    conn.execute(
        "UPDATE skill_registry SET enabled = 0 WHERE name = 'disabled-skill'",
        [],
    )
    .unwrap();
    drop(conn);
    let mut scanned = mk_row("disabled-skill");
    scanned.description = "updated by reload".into();
    scanned.enabled = true;
    let merged = upsert_skill(root, scanned).expect("reload upsert");
    assert!(!merged.enabled);
    assert_eq!(merged.description, "updated by reload");
    assert!(!list_skills(root).unwrap()[0].enabled);
}

#[test]
fn explicit_install_source_survives_incorrect_builtin_scan() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    // 第三方安装的目录物理位于用户容器内，这正是它与随应用发布的内置的区别。
    let installed_path = root.join("skills").join("user").join("thirdparty-skill");
    let mut installed = mk_row("thirdparty-skill");
    installed.source = "thirdparty".to_string();
    installed.source_path = installed_path.to_string_lossy().to_string();
    upsert_skill(root, installed).unwrap();
    let mut scanned = mk_row("thirdparty-skill");
    scanned.source = "builtin".to_string();
    scanned.is_builtin = true;
    scanned.source_path = installed_path.to_string_lossy().to_string();
    let merged = upsert_skill(root, scanned).unwrap();
    assert_eq!(merged.source, "thirdparty");
    assert!(!merged.is_builtin);
}

/// 名字被随应用发布的内置占用时，内置赢：sidecar 已经跳过用户目录下的同名副本
/// （SKILL_BUILTIN_SHADOW_IGNORED），界面若还显示"用户上传 + 可卸载"就与运行时不符。
/// 线上真实症状：`plugin-creator` 的 source_path 指向内置目录，source 却是 upload。
#[test]
fn app_shipped_builtin_reclaims_name_from_stale_upload_row() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut uploaded = mk_row("plugin-creator");
    uploaded.source = "upload".to_string();
    uploaded.source_path = root
        .join("skills")
        .join("user")
        .join("plugin-creator")
        .to_string_lossy()
        .to_string();
    upsert_skill(root, uploaded).unwrap();
    set_skill_source(root, "plugin-creator", "upload").unwrap();
    let mut shipped = mk_row("plugin-creator");
    shipped.source = "builtin".to_string();
    shipped.is_builtin = true;
    shipped.source_path = dir
        .path()
        .parent()
        .unwrap()
        .join("app-bundle")
        .join("skills")
        .join("builtin")
        .join("plugin-creator")
        .to_string_lossy()
        .to_string();
    let merged = upsert_skill(root, shipped).unwrap();
    assert_eq!(merged.source, "builtin");
    assert!(merged.is_builtin);
}

/// 纠正来源不能顺手清空使用计数——那是本地统计字段。
#[test]
fn reclaiming_builtin_name_keeps_local_use_count() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut uploaded = mk_row("plugin-creator");
    uploaded.source = "upload".to_string();
    upsert_skill(root, uploaded).unwrap();
    {
        let conn = open_skill_conn(root).unwrap();
        conn.execute(
            "UPDATE skill_registry SET source = 'upload', use_count = 39 \
             WHERE name = 'plugin-creator'",
            [],
        )
        .unwrap();
    }
    let mut shipped = mk_row("plugin-creator");
    shipped.source = "builtin".to_string();
    shipped.is_builtin = true;
    shipped.source_path = "/opt/app/skills/builtin/plugin-creator".to_string();
    let merged = upsert_skill(root, shipped).unwrap();
    assert_eq!(merged.source, "builtin");
    assert_eq!(merged.use_count, 39);
}

#[test]
fn install_transaction_can_mark_user_upload_source() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("uploaded")).unwrap();
    set_skill_source(root, "uploaded", "upload").unwrap();
    let uploaded = list_skills(root)
        .unwrap()
        .into_iter()
        .find(|row| row.name == "uploaded")
        .unwrap();
    assert_eq!(uploaded.source, "upload");
    assert!(!uploaded.is_builtin);
}

/// 用户改了 frontmatter `name`：同一 `source_path` 的行按重命名处理，`uuid`（企业登记的
/// `client_skill_uuid`）与 `enabled` / `custom_name` 原样保留，旧名行被删——否则企业清单
/// 对账会把旧 uuid 当"原件已删"去软删企业 Skill，再把新 uuid 当新 Skill 重新登记。
#[test]
fn renaming_skill_in_place_keeps_uuid_and_local_fields() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let skill_dir = dir.path().join("my-skill");
    std::fs::create_dir_all(&skill_dir).unwrap();
    std::fs::write(skill_dir.join("SKILL.md"), "---\nname: old-name\n---\nbody").unwrap();
    let mut first = mk_row("old-name");
    first.source = "upload".to_string();
    first.source_path = skill_dir.to_string_lossy().to_string();
    let first = upsert_skill(root, first).unwrap();
    assert!(!first.uuid.is_empty());
    {
        let conn = open_skill_conn(root).unwrap();
        conn.execute(
            "UPDATE skill_registry SET enabled = 0, custom_name = '我的技能' WHERE name = 'old-name'",
            [],
        )
        .unwrap();
    }

    std::fs::write(skill_dir.join("SKILL.md"), "---\nname: new-name\n---\nbody").unwrap();
    let mut renamed = mk_row("new-name");
    renamed.source = "upload".to_string();
    renamed.source_path = skill_dir.to_string_lossy().to_string();
    let merged = upsert_skill(root, renamed).unwrap();
    assert_eq!(merged.uuid, first.uuid, "重命名必须保留 uuid");
    assert!(!merged.enabled, "重命名保留本地启用状态");
    assert_eq!(merged.custom_name, "我的技能");
    assert_eq!(merged.sync_error, "");

    let names: Vec<String> = list_skills(root)
        .unwrap()
        .into_iter()
        .map(|s| s.name)
        .collect();
    assert_eq!(
        names,
        vec!["new-name".to_string()],
        "旧名行应被删除，不留孤儿"
    );
}

/// 解析失败被标 `sync_error` 后，修好并重新发现时 `upsert_skill` 清空标记。
#[test]
fn upsert_clears_sync_error_on_rediscovery() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    upsert_skill(root, mk_row("flaky")).unwrap();
    {
        let conn = open_skill_conn(root).unwrap();
        conn.execute(
            "UPDATE skill_registry SET sync_error = 'SKILL_MD_YAML_INVALID: x' WHERE name = 'flaky'",
            [],
        )
        .unwrap();
    }
    let before = list_skills(root)
        .unwrap()
        .into_iter()
        .find(|s| s.name == "flaky")
        .unwrap();
    assert!(!before.sync_error.is_empty());
    let after = upsert_skill(root, mk_row("flaky")).unwrap();
    assert_eq!(after.sync_error, "");
    assert_eq!(after.uuid, before.uuid);
}
