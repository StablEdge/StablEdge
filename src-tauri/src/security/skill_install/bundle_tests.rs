use super::*;

const SOURCE_UPLOAD: &str = "upload";

/// 已登记的成员（registry 行在）。
fn member(name: &str, path: Option<&Path>, source: &str) -> BundleMemberRow {
    BundleMemberRow {
        skill_uuid: format!("uuid-{name}"),
        skill_name: name.to_string(),
        source_path: Some(path.map_or_else(String::new, |p| p.to_string_lossy().to_string())),
        is_builtin: false,
        source: Some(source.to_string()),
    }
}

/// registry 行已被 stale cleanup 删掉的成员。
fn unregistered(name: &str) -> BundleMemberRow {
    BundleMemberRow {
        skill_uuid: format!("uuid-{name}"),
        skill_name: name.to_string(),
        source_path: None,
        is_builtin: false,
        source: None,
    }
}

fn names(rows: &[BundleMemberRow]) -> Vec<&str> {
    rows.iter().map(|row| row.skill_name.as_str()).collect()
}

fn make_skill(root: &Path, name: &str) -> PathBuf {
    let dir = root.join(name);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("SKILL.md"), name).unwrap();
    dir
}

#[test]
fn plan_removes_user_children_and_stale_rows() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let one = make_skill(&user, "one");
    let members = [
        member("one", Some(&one), SOURCE_UPLOAD),
        unregistered("gone"),
        member("ghost", Some(&user.join("ghost")), "agent"),
    ];
    let plan = plan_bundle_uninstall(&members, &user);
    assert_eq!(plan.dirs, [fs::canonicalize(&one).unwrap()]);
    assert_eq!(names(&plan.removed), ["one", "gone", "ghost"]);
    assert_eq!(plan.kept, 0);
}

/// 内置 / 插件 / 企业 / 市场 / 第三方来源只移出：即使目录就在 user/ 下也不进隔离区、不删 registry 行；
/// 用户来源但目录在别处的也只移出。旧版本留下 `is_builtin` 标记的同样保留。
#[test]
fn plan_keeps_members_owned_by_other_channels() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let builtin_dir = make_skill(&root.path().join("builtin"), "b");
    let plugin_dir = make_skill(&root.path().join("plugins").join("p"), "skill");
    let market_dir = make_skill(&user, "m");
    let thirdparty_dir = make_skill(&user, "t");
    let outside_dir = make_skill(&root.path().join("agent-skills"), "a");
    let legacy_dir = make_skill(&user, "legacy");
    let mut legacy = member("legacy", Some(&legacy_dir), SOURCE_UPLOAD);
    legacy.is_builtin = true;
    let members = [
        member("b", Some(&builtin_dir), "builtin"),
        member("p", Some(&plugin_dir), "plugin"),
        member("e", None, "enterprise_managed"),
        member("m", Some(&market_dir), "marketplace"),
        member("t", Some(&thirdparty_dir), "thirdparty"),
        member("a", Some(&outside_dir), "agent"),
        legacy,
    ];
    let plan = plan_bundle_uninstall(&members, &user);
    assert!(plan.dirs.is_empty());
    assert!(plan.removed.is_empty());
    assert_eq!(plan.kept, members.len());
}

/// 整组卸载只隔离计划里的目录：只移出的成员目录在隔离之后原封不动。
#[test]
fn uninstall_quarantine_never_touches_kept_member_dirs() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let mine = make_skill(&user, "mine");
    let kept_dirs = [
        (
            "b",
            make_skill(&root.path().join("builtin"), "b"),
            "builtin",
        ),
        ("p", make_skill(&root.path().join("plugins"), "p"), "plugin"),
        ("m", make_skill(&user, "m"), "marketplace"),
        ("t", make_skill(&user, "t"), "thirdparty"),
    ];
    let mut members = vec![member("mine", Some(&mine), SOURCE_UPLOAD)];
    members.extend(
        kept_dirs
            .iter()
            .map(|(name, dir, source)| member(name, Some(dir), source)),
    );
    members.push(member("e", None, "enterprise_managed"));

    let plan = plan_bundle_uninstall(&members, &user);
    let moved = quarantine_dirs(&plan.dirs, &root.path().join("q")).unwrap();

    assert_eq!(moved.len(), 1);
    assert!(!mine.exists());
    for (name, dir, _) in &kept_dirs {
        assert!(dir.join("SKILL.md").exists(), "{name} must stay");
    }
    assert_eq!(names(&plan.removed), ["mine"]);
}

#[test]
fn plan_tolerates_missing_user_root() {
    let root = tempfile::tempdir().unwrap();
    let outside = make_skill(root.path(), "outside");
    let members = [
        member("outside", Some(&outside), SOURCE_UPLOAD),
        member("ghost", Some(&root.path().join("ghost")), SOURCE_UPLOAD),
    ];
    let plan = plan_bundle_uninstall(&members, &root.path().join("no-user"));
    assert!(plan.dirs.is_empty());
    assert_eq!(names(&plan.removed), ["ghost"]);
    assert_eq!(plan.kept, 1);
}

#[test]
fn classify_member_dir_matches_single_uninstall_rule() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let inside = make_skill(&user, "inside");
    let nested = make_skill(&user.join("group"), "nested");
    let outside = make_skill(root.path(), "outside");
    let canonical = fs::canonicalize(&user).unwrap();
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let (inside_s, nested_s, outside_s) = (text(&inside), text(&nested), text(&outside));
    let (inside_p, nested_p, outside_p) = (
        Some(inside_s.as_str()),
        Some(nested_s.as_str()),
        Some(outside_s.as_str()),
    );
    assert_eq!(
        classify_member_dir(inside_p, &canonical),
        MemberDir::Inside(fs::canonicalize(&inside).unwrap())
    );
    assert_eq!(
        classify_member_dir(nested_p, &canonical),
        MemberDir::Outside
    );
    assert_eq!(
        classify_member_dir(outside_p, &canonical),
        MemberDir::Outside
    );
    assert_eq!(
        classify_member_dir(Some(""), &canonical),
        MemberDir::Missing
    );
    assert_eq!(classify_member_dir(None, &canonical), MemberDir::Missing);
}

#[test]
fn quarantine_moves_all_and_restore_puts_them_back() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let dirs = vec![make_skill(&user, "one"), make_skill(&user, "two")];
    let quarantine = root.path().join("q");
    let moved = quarantine_dirs(&dirs, &quarantine).unwrap();
    assert!(dirs.iter().all(|dir| !dir.exists()));
    assert!(restore_all(&moved));
    assert!(dirs.iter().all(|dir| dir.join("SKILL.md").exists()));
}

#[test]
fn quarantine_failure_restores_already_moved() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let one = make_skill(&user, "one");
    let dirs = vec![one.clone(), user.join("missing")];
    let result = quarantine_dirs(&dirs, &root.path().join("q"));
    assert!(matches!(result, Err(SkillInstallError::Io(_))));
    assert!(one.join("SKILL.md").exists());
}

/// 把 `link` 建成指向 `target` 的目录联接（Windows）/ 符号链接（其它平台）；建不了返回 false。
fn link_dir(target: &Path, link: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut command = std::process::Command::new("cmd");
        command.args(["/c", "mklink", "/J"]).arg(link).arg(target);
        crate::process::no_window::apply_std(&mut command);
        command.output().is_ok_and(|out| out.status.success())
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

/// registry 行已不在的成员没有路径可用：哪怕 user/ 下和别处都有同名目录，也一个都不进隔离区。
#[test]
fn stale_row_member_never_quarantines_any_dir() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let same_name_inside = make_skill(&user, "gone");
    let same_name_outside = make_skill(&root.path().join("agent-skills"), "gone");
    let plan = plan_bundle_uninstall(&[unregistered("gone")], &user);
    assert!(plan.dirs.is_empty());
    assert_eq!(names(&plan.removed), ["gone"]);
    let moved = quarantine_dirs(&plan.dirs, &root.path().join("q")).unwrap();
    assert!(moved.is_empty());
    assert!(same_name_inside.join("SKILL.md").exists());
    assert!(same_name_outside.join("SKILL.md").exists());
}

/// 用 `..` 绕出 user/ 的路径按真实路径判定：只移出、不删；规范化后仍在 user/ 下的照常删。
#[test]
fn dot_dot_paths_are_judged_by_real_location() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    fs::create_dir_all(user.join("sub")).unwrap();
    let escaped = make_skill(&root.path().join("outside"), "esc");
    let inside = make_skill(&user, "ok");
    let members = [
        member(
            "esc",
            Some(&user.join("..").join("outside").join("esc")),
            SOURCE_UPLOAD,
        ),
        member(
            "ok",
            Some(&user.join("sub").join("..").join("ok")),
            SOURCE_UPLOAD,
        ),
    ];
    let plan = plan_bundle_uninstall(&members, &user);
    assert_eq!(plan.dirs, [fs::canonicalize(&inside).unwrap()]);
    assert_eq!(names(&plan.removed), ["ok"]);
    assert_eq!(plan.kept, 1);
    quarantine_dirs(&plan.dirs, &root.path().join("q")).unwrap();
    assert!(escaped.join("SKILL.md").exists());
}

/// user/ 下的联接指向别处：真实路径不在 user/ 下，只移出，联接目标原封不动。
#[test]
fn junction_out_of_user_dir_is_only_removed_from_bundle() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    fs::create_dir_all(&user).unwrap();
    let target = make_skill(&root.path().join("outside"), "real");
    let link = user.join("linked");
    if !link_dir(&target, &link) {
        return;
    }
    let plan = plan_bundle_uninstall(&[member("linked", Some(&link), SOURCE_UPLOAD)], &user);
    assert!(plan.dirs.is_empty());
    assert!(plan.removed.is_empty());
    assert_eq!(plan.kept, 1);
    quarantine_dirs(&plan.dirs, &root.path().join("q")).unwrap();
    assert!(target.join("SKILL.md").exists());
}

/// 整组卸载与单个卸载共用 [`resolve_user_skill_dir`]：同一套 `UnsafePath` / `SourceUnavailable`。
#[test]
fn shared_path_rule_matches_single_uninstall_errors() {
    let root = tempfile::tempdir().unwrap();
    let user = root.path().join("user");
    let inside = make_skill(&user, "inside");
    let outside = make_skill(root.path(), "outside");
    let canonical = fs::canonicalize(&user).unwrap();
    let text = |p: &Path| p.to_string_lossy().into_owned();
    assert_eq!(
        resolve_user_skill_dir(&text(&inside), &canonical).unwrap(),
        fs::canonicalize(&inside).unwrap()
    );
    assert!(matches!(
        resolve_user_skill_dir(&text(&outside), &canonical),
        Err(SkillInstallError::UnsafePath)
    ));
    assert!(matches!(
        resolve_user_skill_dir(&text(&user.join("missing")), &canonical),
        Err(SkillInstallError::SourceUnavailable)
    ));
}
