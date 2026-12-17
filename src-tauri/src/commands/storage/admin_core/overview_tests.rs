use std::path::Path;

use super::*;

fn write(path: &Path, bytes: usize) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, vec![b'x'; bytes]).unwrap();
}

fn sample_user_root(root: &Path) {
    write(&root.join("conversations/t1/out/a.md"), 10);
    write(
        &root.join("worktrees/sandboxes/k/shadow.git/objects/ab/cd"),
        1000,
    );
    write(&root.join("worktrees/sandboxes/k/0/src.rs"), 20);
    write(&root.join("user.db"), 300);
    write(&root.join("user.db-wal"), 30);
    write(&root.join("llm_usage.db"), 40);
    write(&root.join("cache/edits/x"), 5);
    write(&root.join("image_payloads/t1/p.b64"), 6);
    write(&root.join("plugin/p/manifest.json"), 7);
    write(&root.join("runtime/ai/model.bin"), 50);
    write(&root.join("runtime/other/tool.bin"), 8);
    write(&root.join("skills/s/SKILL.md"), 9);
    write(&root.join("preferences.json"), 1);
}

fn paths_for(user_root: &Path, plugin_data: &Path, kb: &Path) -> OverviewPaths {
    OverviewPaths {
        user_root: user_root.to_path_buf(),
        plugin_data: plugin_data.to_path_buf(),
        knowledge_base: kb.to_path_buf(),
    }
}

#[test]
fn buckets_partition_total_and_include_databases_and_worktrees() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("user");
    sample_user_root(&root);
    write(&root.join("plugindata/p/blob"), 70);
    let kb = dir.path().join("kb");
    write(&kb.join("doc.md"), 4000);

    let got = compute(&paths_for(&root, &root.join("plugindata"), &kb));
    assert_eq!(got.conversations, 10);
    assert_eq!(got.worktrees, 1020);
    assert_eq!(got.worktrees_git, 1000);
    assert_eq!(got.databases, 370);
    assert_eq!(got.cache, 11);
    assert_eq!(got.plugins, 77);
    assert_eq!(got.ai_runtime, 50);
    assert_eq!(got.other, 18);
    assert_eq!(got.knowledge_base, 4000);
    let parts = got.conversations
        + got.worktrees
        + got.databases
        + got.cache
        + got.plugins
        + got.ai_runtime
        + got.other;
    assert_eq!(got.total, parts);
    // 影子仓库的对象不计文件数：样例里 13 个文件去掉它是 12 个，再加 1 个插件数据文件。
    assert_eq!(got.files, 13);
    assert_eq!(got.skipped, 0);
}

#[test]
fn external_plugin_data_counts_in_total_and_never_makes_other_negative() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("user");
    sample_user_root(&root);
    let external = dir.path().join("external-plugins");
    write(&external.join("p/blob"), 5000);

    let got = compute(&paths_for(&root, &external, &dir.path().join("kb")));
    assert_eq!(got.plugins, 5007);
    assert_eq!(got.other, 18);
    assert_eq!(got.total, 6486);
    assert_eq!(got.knowledge_base, 0);
}

#[test]
fn knowledge_base_inside_user_root_is_not_double_counted() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("user");
    sample_user_root(&root);
    let kb = root.join("KnowledgeBase");
    write(&kb.join("doc.md"), 900);

    let got = compute(&paths_for(&root, &root.join("plugindata"), &kb));
    assert_eq!(got.knowledge_base, 900);
    assert_eq!(got.other, 18);
}

#[test]
fn plugin_dir_at_or_above_user_root_is_not_walked_twice() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("user");
    sample_user_root(&root);
    let base = compute(&paths_for(
        &root,
        &root.join("plugindata"),
        &dir.path().join("kb"),
    ));
    let odd = compute(&paths_for(&root, dir.path(), &dir.path().join("kb")));
    assert_eq!(odd.total, base.total);
}

#[test]
fn missing_user_root_yields_zeros() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("absent");
    let got = compute(&paths_for(
        &root,
        &root.join("plugindata"),
        &root.join("kb"),
    ));
    assert_eq!(got, Breakdown::default());
}
