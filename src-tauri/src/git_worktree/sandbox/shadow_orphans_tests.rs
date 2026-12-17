//! 无主影子仓库的分类与手动清理：结构不符、被链接出去的目录、仍被引用的都不删。

use std::path::Path;

use tempfile::tempdir;

use super::shadow::{SHADOW_DIR, SNAPSHOT_REF};
use super::shadow_orphans::{clean, scan, ShadowOrphanKind};
use super::shadow_reclaim_tests::{bare_shadow, dangling_object, non_git};
use super::tests::{git, git_available};
use super::*;

/// 把 `link` 建成指向 `target` 的目录联接（Windows）/ 符号链接（其它平台）。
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

#[tokio::test]
async fn classifies_failed_and_gone_shadows() {
    let (user_root, plain) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(plain.path()).await {
        return;
    }
    let u = user_root.path();
    let root = sandboxes_root(u);
    let dir = |key: &str| root.join(key).join(SHADOW_DIR);
    let gone = plain.path().join("gone");

    // 项目没了、但有快照 ref：归「项目已不存在」。
    bare_shadow(&dir("goneref"), &gone);
    let oid = dangling_object(&dir("goneref"), "snapshot\n");
    git(&dir("goneref"), &["update-ref", SNAPSHOT_REF, &oid]);
    // `init` 都没做完的空壳：归「建沙箱失败」。
    std::fs::create_dir_all(dir("shell")).unwrap();
    // 项目还在且有 ref：仍可能被下次建分支复用，不算。
    bare_shadow(&dir("alive"), plain.path());
    let oid = dangling_object(&dir("alive"), "kept\n");
    git(&dir("alive"), &["update-ref", SNAPSHOT_REF, &oid]);

    let found = scan(u).await.unwrap();
    let kind_of = |key: &str| {
        found
            .items
            .iter()
            .find(|item| item.key == key)
            .map(|item| item.kind)
    };
    assert_eq!(kind_of("goneref"), Some(ShadowOrphanKind::ProjectGone));
    assert_eq!(kind_of("shell"), Some(ShadowOrphanKind::FailedSnapshot));
    assert_eq!(kind_of("alive"), None);
    assert_eq!((found.gone_count, found.failed_count), (1, 1));
    assert!(found.gone_bytes > 0);

    let cleaned = clean(u).await.unwrap();
    assert_eq!((cleaned.removed, cleaned.failed), (2, 0));
    assert!(!root.join("goneref").exists() && !root.join("shell").exists());
    assert!(dir("alive").is_dir());
}

#[tokio::test]
async fn clean_skips_layout_mismatches_and_linked_directories() {
    let (user_root, plain, outside) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(plain.path()).await {
        return;
    }
    let u = user_root.path();
    let root = sandboxes_root(u);
    let gone = plain.path().join("gone");

    // `shadow.git` 是个文件：不是影子仓库。
    std::fs::create_dir_all(root.join("file")).unwrap();
    std::fs::write(root.join("file").join(SHADOW_DIR), "not a repo").unwrap();
    // 名字不对的裸仓库：不是影子仓库。
    bare_shadow(&root.join("renamed").join("other.git"), &gone);
    // `<key>` 是指向沙箱目录之外的链接：删除可能穿到别处，不碰。
    let target = outside.path().join("victim");
    bare_shadow(&target.join(SHADOW_DIR), &gone);
    let linked_key = link_dir(&target, &root.join("linkedkey"));
    // `shadow.git` 本身是链接。
    let target_git = outside.path().join("victim2.git");
    bare_shadow(&target_git, &gone);
    std::fs::create_dir_all(root.join("linkedgit")).unwrap();
    let linked_git = link_dir(&target_git, &root.join("linkedgit").join(SHADOW_DIR));

    assert!(scan(u).await.unwrap().items.is_empty());
    let cleaned = clean(u).await.unwrap();
    assert_eq!((cleaned.removed, cleaned.failed), (0, 0));
    assert!(root.join("file").join(SHADOW_DIR).is_file());
    assert!(root.join("renamed").join("other.git").is_dir());
    if linked_key {
        assert!(target.join(SHADOW_DIR).join("HEAD").is_file());
    }
    if linked_git {
        assert!(target_git.join("HEAD").is_file());
    }
}
