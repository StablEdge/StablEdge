use super::*;

/// 现场生成虚构来源：根下 `top.txt`，候选目录 `skills/demo/` 下 SKILL.md 与 `ref/a.md`。
fn fake_source() -> tempfile::TempDir {
    let temp = tempfile::tempdir().expect("tempdir");
    let demo = temp.path().join("skills").join("demo");
    fs::create_dir_all(demo.join("ref")).expect("dirs");
    fs::write(temp.path().join("top.txt"), b"FAKE-1").expect("top");
    fs::write(demo.join("SKILL.md"), b"---\nname: demo\n---").expect("manifest");
    fs::write(demo.join("ref").join("a.md"), b"FAKE-2").expect("ref");
    temp
}

#[test]
fn candidate_subtree_hash_equals_hash_of_candidate_directory_alone() {
    let source = fake_source();
    let whole = digest_directory(source.path()).expect("whole");
    let alone = digest_directory(&source.path().join("skills").join("demo")).expect("alone");
    assert_eq!(
        subtree_hash(&whole, "skills/demo"),
        subtree_hash(&alone, ROOT_RELATIVE)
    );
    assert_ne!(
        subtree_hash(&whole, ""),
        subtree_hash(&whole, "skills/demo")
    );
}

#[test]
fn describe_lists_subtree_relative_paths_with_hex_sha() {
    let source = fake_source();
    let table = digest_directory(source.path()).expect("table");
    let files = describe(&table, "skills/demo");
    let paths: Vec<&str> = files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(paths, vec!["SKILL.md", "ref/a.md"]);
    assert_eq!(files[1].size, 6);
    assert_eq!(files[1].sha256.len(), 64);
    assert_eq!(describe(&table, "").len(), 3);
}

#[test]
fn prefix_does_not_match_sibling_with_same_leading_name() {
    let temp = tempfile::tempdir().expect("tempdir");
    fs::create_dir_all(temp.path().join("demo")).expect("demo");
    fs::create_dir_all(temp.path().join("demo-2")).expect("demo-2");
    fs::write(temp.path().join("demo").join("a.txt"), b"FAKE-1").expect("a");
    fs::write(temp.path().join("demo-2").join("b.txt"), b"FAKE-2").expect("b");
    let table = digest_directory(temp.path()).expect("table");
    assert_eq!(describe(&table, "demo").len(), 1);
}

#[tokio::test]
async fn recheck_detects_content_change_with_same_size() {
    let source = fake_source();
    let root = source.path().to_path_buf();
    let before = recheck_source(root.clone()).await.expect("before");
    let candidate_before = before.candidate_hash("skills/demo");
    let target = root.join("skills").join("demo").join("ref").join("a.md");
    fs::write(target, b"FAKE-3").expect("rewrite");
    let after = recheck_source(root).await.expect("after");
    assert_ne!(before.source_hash(), after.source_hash());
    assert_ne!(candidate_before, after.candidate_hash("skills/demo"));
}

#[test]
fn confirm_table_recomputes_when_listing_disagrees() {
    let source = fake_source();
    let mut stale = digest_directory(source.path()).expect("table");
    let expected = subtree_hash(&stale, "");
    stale.insert(
        "ghost.txt".to_string(),
        FileDigest {
            size: 1,
            sha256: [0; 32],
        },
    );
    let confirmed = confirm_table(source.path(), stale).expect("confirmed");
    assert_eq!(subtree_hash(&confirmed, ""), expected);
}

#[test]
fn join_relative_handles_root_and_nested_paths() {
    let root = Path::new("base");
    assert_eq!(join_relative(root, ROOT_RELATIVE), root.to_path_buf());
    assert_eq!(join_relative(root, ""), root.to_path_buf());
    assert_eq!(join_relative(root, "a/b"), root.join("a").join("b"));
}
