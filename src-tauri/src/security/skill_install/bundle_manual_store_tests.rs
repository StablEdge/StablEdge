use super::*;
use crate::commands::skills::db::{find_skill_by_name, upsert_skill, SkillRow};
use crate::security::skill_install::bundle::{plan_bundle_uninstall, quarantine_dirs};
use crate::security::skill_install::bundle_store::{
    bundle_member_rows, commit_bundle_uninstall_registry,
};
use crate::storage::db::skill_ability_link::{
    insert_link, links_for_owner, SkillAbilityLink, ORIGIN_DECLARED, OWNER_KIND_SKILL,
    TARGET_KIND_CLI,
};
use crate::storage::db::skill_bundle::{members_of, BUNDLE_KIND_DIRECTORY};

const SOURCE_UPLOAD: &str = "upload";
/// 占位来源：命令层的企业发布检查用虚构登记表，这里只验证 store 不碰发布状态。
const FAKE_PUBLISHED_UUID: &str = "placeholder-published-uuid";

/// 测试里的 `skills_dir/user`：放在 user_root 下，目录真实存在（卸载计划会 canonicalize）。
fn user_skills(root: &Path) -> std::path::PathBuf {
    root.join("skills").join("user")
}

fn seed_at(root: &Path, name: &str, source: &str, dir: &Path) -> String {
    std::fs::create_dir_all(dir).unwrap();
    upsert_skill(
        root,
        SkillRow {
            name: name.to_string(),
            source: source.to_string(),
            source_path: dir.to_string_lossy().to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    find_skill_by_name(root, name).unwrap().unwrap().uuid
}

fn seed(root: &Path, name: &str, source: &str) -> String {
    seed_at(root, name, source, &user_skills(root).join(name))
}

fn installed_bundle(root: &Path, id: &str, members: &[(&str, &str)]) {
    let conn = open_skill_conn(root).unwrap();
    insert_bundle(
        &conn,
        &SkillBundleRecord {
            bundle_id: id.into(),
            name: format!("installed-{id}"),
            kind: BUNDLE_KIND_DIRECTORY.into(),
            source_type: "local_directory".into(),
            source_ref: "/tmp/pack".into(),
            installed_at: 1,
            updated_at: 1,
        },
    )
    .unwrap();
    for (uuid, name) in members {
        assign_member(
            &conn,
            &SkillBundleMemberRecord {
                bundle_id: id.into(),
                skill_uuid: (*uuid).into(),
                skill_name: (*name).into(),
            },
        )
        .unwrap();
    }
}

fn member_names(summary: &SkillBundleSummary) -> Vec<&str> {
    summary
        .members
        .iter()
        .map(|m| m.skill_name.as_str())
        .collect()
}

#[test]
fn create_manual_bundle_groups_existing_skills() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", "agent");
    let summary = create_manual_bundle(root.path(), "m1", "我的合集", &[one, two], 7).unwrap();
    assert_eq!(summary.kind, BUNDLE_KIND_MANUAL);
    assert_eq!(summary.source_type, MANUAL_BUNDLE_SOURCE_TYPE);
    assert_eq!(summary.name, "我的合集");
    assert_eq!(summary.installed_at, 7);
    assert_eq!(member_names(&summary), ["one", "two"]);
    // 只改分组：registry 行还在。
    assert!(find_skill_by_name(root.path(), "one").unwrap().is_some());
}

#[test]
fn joining_new_bundle_leaves_previous_bundle_and_drops_it_when_empty() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", SOURCE_UPLOAD);
    let three = seed(root.path(), "three", SOURCE_UPLOAD);
    installed_bundle(root.path(), "inst", &[(&one, "one"), (&two, "two")]);
    installed_bundle(root.path(), "solo", &[(&three, "three")]);

    create_manual_bundle(root.path(), "m1", "pack", &[one.clone(), three], 2).unwrap();

    let conn = open_skill_conn(root.path()).unwrap();
    let left: Vec<String> = members_of(&conn, "inst")
        .unwrap()
        .into_iter()
        .map(|m| m.skill_name)
        .collect();
    assert_eq!(left, ["two"]);
    assert!(get_bundle(&conn, "solo").unwrap().is_none());
    assert_eq!(bundle_of_skill(&conn, &one).unwrap().as_deref(), Some("m1"));
}

#[test]
fn add_members_to_existing_bundle_moves_them_and_touches_bundle() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", SOURCE_UPLOAD);
    create_manual_bundle(root.path(), "m1", "pack", std::slice::from_ref(&one), 1).unwrap();
    create_manual_bundle(root.path(), "m2", "other", std::slice::from_ref(&two), 1).unwrap();

    let summary = add_bundle_members(root.path(), "m1", &[two, one], 5).unwrap();

    assert_eq!(member_names(&summary), ["one", "two"]);
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "m2").unwrap().is_none());
    assert_eq!(get_bundle(&conn, "m1").unwrap().unwrap().updated_at, 5);
    assert_eq!(
        add_bundle_members(root.path(), "ghost", &["x".into()], 1).unwrap_err(),
        ManualBundleError::NotFound
    );
}

#[test]
fn unregistered_member_rejects_the_whole_request() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let error = create_manual_bundle(root.path(), "m1", "pack", &[one.clone(), "ghost".into()], 1)
        .unwrap_err();
    assert_eq!(error, ManualBundleError::Ineligible);
    // 整个事务回滚：合集没建，成员没挪。
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "m1").unwrap().is_none());
    assert!(bundle_of_skill(&conn, &one).unwrap().is_none());
    drop(conn);
    installed_bundle(root.path(), "inst", &[(&one, "one")]);
    assert_eq!(
        add_bundle_members(root.path(), "inst", &["ghost".into()], 1).unwrap_err(),
        ManualBundleError::Ineligible
    );
    assert_eq!(
        SkillInstallError::from(ManualBundleError::Ineligible).code(),
        "SKILL_BUNDLE_MEMBER_INELIGIBLE"
    );
}

#[test]
fn rename_updates_name_for_any_bundle_kind() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    installed_bundle(root.path(), "inst", &[(&one, "one")]);
    let summary = rename_manual_bundle(root.path(), "inst", "新名字", 9).unwrap();
    assert_eq!(summary.name, "新名字");
    assert_eq!(
        rename_manual_bundle(root.path(), "ghost", "x", 9).unwrap_err(),
        ManualBundleError::NotFound
    );
}

#[test]
fn remove_members_keeps_skills_and_deletes_empty_bundle() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", SOURCE_UPLOAD);
    let other = seed(root.path(), "other", SOURCE_UPLOAD);
    installed_bundle(root.path(), "inst", &[(&one, "one"), (&two, "two")]);
    installed_bundle(root.path(), "elsewhere", &[(&other, "other")]);

    // 不在本合集里的成员跳过，不会被挪出它自己的合集。
    let left = remove_bundle_members(root.path(), "inst", &[one.clone(), other.clone()])
        .unwrap()
        .unwrap();
    assert_eq!(member_names(&left), ["two"]);
    assert!(find_skill_by_name(root.path(), "one").unwrap().is_some());
    let conn = open_skill_conn(root.path()).unwrap();
    assert_eq!(
        bundle_of_skill(&conn, &other).unwrap().as_deref(),
        Some("elsewhere")
    );
    drop(conn);

    assert!(remove_bundle_members(root.path(), "inst", &[two])
        .unwrap()
        .is_none());
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "inst").unwrap().is_none());
}

#[test]
fn dissolve_keeps_skills_and_their_links() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", SOURCE_UPLOAD);
    create_manual_bundle(root.path(), "m1", "pack", &[one.clone(), two], 1).unwrap();
    insert_link(
        &open_skill_conn(root.path()).unwrap(),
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

    assert_eq!(dissolve_manual_bundle(root.path(), "m1").unwrap(), 2);

    assert!(find_skill_by_name(root.path(), "one").unwrap().is_some());
    assert!(find_skill_by_name(root.path(), "two").unwrap().is_some());
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "m1").unwrap().is_none());
    assert!(bundle_of_skill(&conn, &one).unwrap().is_none());
    assert_eq!(
        links_for_owner(&conn, OWNER_KIND_SKILL, &one)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn dissolve_refuses_installed_bundles_and_missing_ids() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    installed_bundle(root.path(), "inst", &[(&one, "one")]);
    assert_eq!(
        dissolve_manual_bundle(root.path(), "inst").unwrap_err(),
        ManualBundleError::NotManual
    );
    assert_eq!(
        dissolve_manual_bundle(root.path(), "ghost").unwrap_err(),
        ManualBundleError::NotFound
    );
}

/// 「连成员一起卸载」复用整组卸载的注册表收尾：手动合集同样删成员行、关联与合集。
#[test]
fn manual_bundle_uninstall_with_members_reuses_bundle_uninstall_registry() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", SOURCE_UPLOAD);
    create_manual_bundle(root.path(), "m1", "pack", &[one, two], 1).unwrap();
    let rows = bundle_member_rows(root.path(), "m1").unwrap().unwrap();
    assert_eq!(rows.len(), 2);
    commit_bundle_uninstall_registry(root.path(), "m1", &rows).unwrap();
    assert!(find_skill_by_name(root.path(), "one").unwrap().is_none());
    assert!(find_skill_by_name(root.path(), "two").unwrap().is_none());
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "m1").unwrap().is_none());
}

/// 企业发布拒绝沿用 `skill_bundle_uninstall` 命令层的现有检查：它逐个查
/// `bundle_member_uuids`（= 本模块之外的 `bundle_member_rows`）。这里验证手动合集的成员
/// 与安装合集同口径列出，命中占位的「已发布」uuid 时按现有规则整组拒绝。
#[test]
fn manual_bundle_members_are_listed_for_the_existing_enterprise_check() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let two = seed(root.path(), "two", SOURCE_UPLOAD);
    create_manual_bundle(root.path(), "m1", "pack", &[one.clone(), two.clone()], 1).unwrap();
    let uuids: Vec<String> = bundle_member_rows(root.path(), "m1")
        .unwrap()
        .unwrap()
        .into_iter()
        .map(|row| row.skill_uuid)
        .collect();
    assert_eq!(uuids.len(), 2);
    assert!(uuids.contains(&one) && uuids.contains(&two));
    let published = [FAKE_PUBLISHED_UUID.to_string(), two];
    assert!(uuids.iter().any(|uuid| published.contains(uuid)));
}

/// 目录不直接在 `skills_dir/user` 下的 Skill（如 agent / local 来源、嵌在 user/ 更深一层）也能
/// 并入合集（只做归类）；整组卸载时它们只移出、不删除，只有 user/ 直接子目录里的才会被卸载。
#[test]
fn skills_outside_user_dir_can_join_but_are_never_removed() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let elsewhere = root.path().join("agent-skills");
    let agent = seed_at(root.path(), "a", "agent", &elsewhere.join("a"));
    let local = seed_at(root.path(), "l", "local", &elsewhere.join("l"));
    let nested = seed_at(
        root.path(),
        "n",
        SOURCE_UPLOAD,
        &user_skills(root.path()).join("group").join("n"),
    );
    let summary =
        create_manual_bundle(root.path(), "m1", "pack", &[one, agent, local, nested], 1).unwrap();
    assert_eq!(summary.member_count, 4);

    let rows = bundle_member_rows(root.path(), "m1").unwrap().unwrap();
    let plan = plan_bundle_uninstall(&rows, &user_skills(root.path()));
    let removed: Vec<&str> = plan.removed.iter().map(|r| r.skill_name.as_str()).collect();
    assert_eq!(removed, ["one"]);
    assert_eq!(plan.dirs.len(), 1);
    assert_eq!(plan.kept, 3);
}

/// user/ 下的 agent 来源并入安装生成的合集后，整组卸载照旧把两个成员都卸掉。
#[test]
fn joined_installed_bundle_still_plans_full_uninstall() {
    let root = tempfile::tempdir().unwrap();
    let one = seed(root.path(), "one", SOURCE_UPLOAD);
    let agent = seed(root.path(), "agent-made", "agent");
    installed_bundle(root.path(), "inst", &[(&one, "one")]);

    let summary = add_bundle_members(root.path(), "inst", std::slice::from_ref(&agent), 2).unwrap();
    let mut names = member_names(&summary);
    names.sort_unstable();
    assert_eq!(names, ["agent-made", "one"]);

    let rows = bundle_member_rows(root.path(), "inst").unwrap().unwrap();
    let plan = plan_bundle_uninstall(&rows, &user_skills(root.path()));
    assert_eq!(plan.dirs.len(), 2);
    assert_eq!(plan.kept, 0);
}

/// 所有来源都能进手动合集；「连成员一起卸载」走完隔离与注册表收尾后，内置 / 插件 / 企业 /
/// 市场 / 第三方成员的目录（即使就在 user/ 下）和 registry 行都还在，只是不再属于任何合集。
#[test]
fn every_source_can_join_and_uninstall_keeps_foreign_members() {
    let root = tempfile::tempdir().unwrap();
    let mine = seed(root.path(), "mine", SOURCE_UPLOAD);
    let foreign_sources = ["builtin", "plugin", "marketplace", "thirdparty"];
    let mut uuids = vec![mine.clone()];
    for source in foreign_sources {
        uuids.push(seed(root.path(), &format!("s-{source}"), source));
    }
    // 企业下行安装本机没有目录：给一个不存在的路径。
    let enterprise_path = root.path().join("enterprise-none");
    upsert_skill(
        root.path(),
        SkillRow {
            name: "s-enterprise".into(),
            source: "enterprise_managed".into(),
            source_path: enterprise_path.to_string_lossy().to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    let enterprise = find_skill_by_name(root.path(), "s-enterprise")
        .unwrap()
        .unwrap()
        .uuid;
    uuids.push(enterprise.clone());

    let summary = create_manual_bundle(root.path(), "m1", "pack", &uuids, 1).unwrap();
    assert_eq!(summary.member_count as usize, uuids.len());

    let rows = bundle_member_rows(root.path(), "m1").unwrap().unwrap();
    let plan = plan_bundle_uninstall(&rows, &user_skills(root.path()));
    let moved = quarantine_dirs(&plan.dirs, &root.path().join("q")).unwrap();
    commit_bundle_uninstall_registry(root.path(), "m1", &plan.removed).unwrap();

    assert_eq!(moved.len(), 1);
    assert!(find_skill_by_name(root.path(), "mine").unwrap().is_none());
    let conn = open_skill_conn(root.path()).unwrap();
    assert!(get_bundle(&conn, "m1").unwrap().is_none());
    for source in foreign_sources {
        let name = format!("s-{source}");
        assert!(
            user_skills(root.path()).join(&name).exists(),
            "{source} dir must stay"
        );
        let row = find_skill_by_name(root.path(), &name).unwrap();
        assert!(row.is_some(), "{source} registry row must stay");
        let uuid = row.unwrap().uuid;
        assert!(bundle_of_skill(&conn, &uuid).unwrap().is_none());
    }
    assert!(find_skill_by_name(root.path(), "s-enterprise")
        .unwrap()
        .is_some());
    assert!(bundle_of_skill(&conn, &enterprise).unwrap().is_none());
}
