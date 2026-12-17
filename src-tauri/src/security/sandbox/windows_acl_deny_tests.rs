//! 遮挡的落盘形状（不起 AppContainer、不需要管理员）：临时目录 + 只需格式合法的假 SID。
//! 核对：计划；遮挡期间 P 断开继承、子树里（运行根子树除外）没有 AppContainer 的继承允许、用户那部分
//! ACE 一条不少；结束后每条路径的整份 DACL（控制位 + ACE 字节）与之前逐项一致、这个 SID 一条不剩；
//! 两次运行共用 P 时按引用计数；中途失败也恢复；用户自己断开继承的 P 原样不动。

use super::test_support::{
    aces, aces_of, context, images, inherited_app_package_allows, layout, non_app_package, policy,
    protected, walk, Layout, DIRECTORY_READ, DIRECTORY_READ_WRITE, SID, SID_B,
};
use super::*;
use crate::security::sandbox::protected::ProtectedRoots;
use crate::security::sandbox::windows_acl::{grant_directory, revoke_path_access, GRANT_MASKS};
use crate::security::sandbox::windows_acl_detach::holders;
use crate::security::sandbox::windows_acl_image::{
    detached_aces, read_image, write_aces, Inheritance,
};
use std::fs;

fn roots(l: &Layout) -> ProtectedRoots {
    ProtectedRoots::new(vec![l.app_data.clone()]).with_install_roots(vec![l.install.clone()])
}

fn program(l: &Layout) -> PathBuf {
    l.snapshot.join("run.py")
}

/// (a) 授权掩码一个都不带 DELETE / FILE_DELETE_CHILD：脚本改不了 P 及其上级的名。
#[test]
fn no_grant_mask_carries_delete_rights() {
    for mask in GRANT_MASKS {
        assert_eq!(mask & NEVER_GRANTED, 0, "{mask:#x}");
    }
    for kind in [ProtectedKind::AppData, ProtectedKind::Install] {
        for (_, mask, _) in protected_entries(kind) {
            assert_eq!(mask & NEVER_GRANTED, 0, "{kind:?} {mask:#x}");
        }
    }
}

#[test]
fn plan_lists_protected_dirs_and_opens_passage_only_under_app_data() {
    let l = layout();
    let masked = roots(&l).contained_in(&l.home);
    let tool = l.install.join("bin");
    let plan = plan(&masked, &[l.snapshot.as_path(), tool.as_path()]);
    assert_eq!(
        plan.protected[&l.app_data],
        (ProtectedKind::AppData, l.home.clone())
    );
    assert_eq!(
        plan.protected[&l.install],
        (ProtectedKind::Install, l.home.clone())
    );
    let passage: Vec<&PathBuf> = plan.passage.keys().collect();
    assert_eq!(passage, vec![&l.app_data.join("ss")]);
}

/// 遮挡期间：(b) P 断开继承，P 子树里除运行根子树外没有 AppContainer 的继承允许，安装目录子树里
/// 只有本次 SID 的读 + 执行；用户那部分 ACE 与原继承逐字节等价（只去掉 INHERITED 位）。
/// 结束后：(c) 每条路径整份 DACL 与之前一致，标记删掉，这个 SID 一条不剩。
#[test]
fn mask_detaches_protected_dirs_and_finish_restores_every_dacl() {
    let l = layout();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&l.home);
    let before = images(&paths);
    let before_p = read_image(&l.app_data).unwrap();
    let sid = AppContainerSid::from_sddl(SID);
    let policy = policy(&l);
    let masked = roots(&l).contained_in(&l.home);
    // 新顺序：先断开 P、再授权（旧用例先授权再遮挡，授权早已继承进 P 子树，快路径不再兜底）。
    let guard = mask_protected(&sid, &masked, &policy, &program(&l), context(&journal)).unwrap();
    grant_directory(&sid, &l.snapshot, DIRECTORY_READ).unwrap();
    grant_directory(&sid, &l.home, DIRECTORY_READ_WRITE).unwrap();
    grant_directory(&sid, &l.exempt, DIRECTORY_READ_WRITE).unwrap();

    assert!(protected(&l.app_data) && protected(&l.install));
    let ctx = context(&journal);
    assert!(ctx.journal().load(&l.app_data).is_some());
    let in_run_root = |path: &Path| path.starts_with(&l.snapshot) || path.starts_with(&l.exempt);
    for path in walk(&l.app_data).iter().filter(|path| !in_run_root(path)) {
        let leaked = inherited_app_package_allows(path);
        assert!(leaked.is_empty(), "{} {leaked:x?}", path.display());
    }
    for path in walk(&l.install).iter().skip(1) {
        assert_eq!(inherited_app_package_allows(path), vec![INSTALL_READ]);
    }
    let now_p = read_image(&l.app_data).unwrap();
    assert_eq!(
        non_app_package(&now_p.aces),
        non_app_package(&detached_aces(&before_p).0)
    );
    let on_p = aces(&l.app_data);
    assert_eq!(on_p.len(), 1, "{on_p:?}");
    assert!(on_p[0].allows() && on_p[0].mask == PASSAGE && on_p[0].flags == 0);
    let on_install = aces(&l.install);
    assert!(on_install.iter().all(|ace| ace.allows()
        && ace.mask == INSTALL_READ
        && u32::from(ace.flags) == THIS_AND_DESCENDANTS.0));
    let passage = aces(&l.app_data.join("ss"));
    assert_eq!(passage.len(), 1, "{passage:?}");
    assert!(passage[0].allows() && !passage[0].inherited() && passage[0].mask == PASSAGE);
    assert!(aces(&l.secret).is_empty());
    for root in [&l.snapshot, &l.exempt] {
        let on_root = aces(root);
        assert!(
            on_root[0].allows() && !on_root[0].inherited(),
            "{on_root:?}"
        );
    }
    for file in [l.snapshot.join("run.py"), l.exempt.join("result.txt")] {
        let on_file = aces(&file);
        assert!(on_file[0].allows() && on_file[0].inherited(), "{on_file:?}");
    }

    guard.finish().unwrap();
    for path in [&l.exempt, &l.snapshot, &l.home, &policy.temp_root] {
        revoke_path_access(path, SID).unwrap();
    }
    assert!(ctx.journal().entries().is_empty());
    assert_eq!(holders(&l.app_data), 0);
    for path in &paths {
        assert!(aces(path).is_empty(), "{} {:?}", path.display(), aces(path));
    }
    assert_eq!(images(&paths), before);
}

/// (d) 两次运行共用同一个 P：第一个走时 P 仍断开、标记仍在；最后一个走时才恢复。
#[test]
fn concurrent_runs_share_detached_dirs_by_reference_count() {
    let l = layout();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&l.home);
    let before = images(&paths);
    let policy = policy(&l);
    let masked = roots(&l).contained_in(&l.home);
    let (first, second) = (
        AppContainerSid::from_sddl(SID),
        AppContainerSid::from_sddl(SID_B),
    );
    let a = mask_protected(&first, &masked, &policy, &program(&l), context(&journal)).unwrap();
    let b = mask_protected(&second, &masked, &policy, &program(&l), context(&journal)).unwrap();
    assert_eq!((holders(&l.app_data), holders(&l.install)), (2, 2));
    a.finish().unwrap();
    assert_eq!(holders(&l.app_data), 1);
    assert!(protected(&l.app_data) && protected(&l.install));
    assert!(context(&journal).journal().load(&l.app_data).is_some());
    assert!(aces(&l.app_data).is_empty());
    assert_eq!(aces_of(&l.app_data, SID_B).len(), 1);
    b.finish().unwrap();
    assert_eq!(holders(&l.app_data), 0);
    assert!(context(&journal).journal().entries().is_empty());
    assert_eq!(images(&paths), before);
}

/// (e) 中途失败（第二个受保护目录建不出来）：返回 Setup，已断开的 P 恢复原样、标记删掉。
#[test]
fn failure_midway_restores_what_was_already_detached() {
    let l = layout();
    let journal = tempfile::tempdir().unwrap();
    let blocker = l.home.join("zz-file");
    fs::write(&blocker, b"not a dir").unwrap();
    let paths = walk(&l.home);
    let before = images(&paths);
    let masked =
        ProtectedRoots::new(vec![l.app_data.clone(), blocker.join("sub")]).contained_in(&l.home);
    assert_eq!(masked.len(), 2);
    let sid = AppContainerSid::from_sddl(SID);
    let result = mask_protected(&sid, &masked, &policy(&l), &program(&l), context(&journal));
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert_eq!(holders(&l.app_data), 0);
    assert!(context(&journal).journal().entries().is_empty());
    assert_eq!(images(&paths), before);
}

/// 用户自己断开继承的 P：不动它的 DACL、不留标记，结束后仍是断开的、逐项一致。
#[test]
fn user_detached_dir_is_left_exactly_as_it_was() {
    let l = layout();
    let journal = tempfile::tempdir().unwrap();
    let image = read_image(&l.app_data).unwrap();
    let (own, _) = detached_aces(&image);
    write_aces(&l.app_data, image.revision, &own, Inheritance::Detached).unwrap();
    let paths = walk(&l.home);
    let before = images(&paths);
    let sid = AppContainerSid::from_sddl(SID);
    let masked = ProtectedRoots::new(vec![l.app_data.clone()]).contained_in(&l.home);
    let guard =
        mask_protected(&sid, &masked, &policy(&l), &program(&l), context(&journal)).unwrap();
    assert_eq!(holders(&l.app_data), 1);
    assert!(context(&journal).journal().load(&l.app_data).is_none());
    assert!(protected(&l.app_data));
    guard.finish().unwrap();
    assert!(protected(&l.app_data));
    assert!(context(&journal).journal().entries().is_empty());
    assert_eq!(images(&paths), before);
}
