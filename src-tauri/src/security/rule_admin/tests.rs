use super::*;
use crate::remote::sftp::RemoteDirEntry;
use crate::security::rule_proposal::io::content_hash;

fn member(root: &Path) -> RuleMemberRoot {
    RuleMemberRoot {
        id: "ws-a".into(),
        name: "a".into(),
        root: RuleRoot::Local(root.to_path_buf()),
    }
}

fn write(root: &Path, relative: &str, content: &str) {
    let path = root.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

async fn listed(root: &Path) -> (Vec<RuleFile>, bool) {
    let (found, complete) = local::scan(root).await.unwrap();
    (into_rule_files(&member(root), found), complete)
}

#[tokio::test]
async fn lists_every_rule_file_and_marks_the_effective_one_per_directory() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "AGENTS.md", "root");
    write(root, "AGENTS.override.md", "root override");
    write(root, ".stabledge/AGENTS.md", "legacy");
    write(root, "services/api/AGENTS.md", "api");
    write(root, "services/web/agent.md", "plain doc");
    write(root, "services/web/AGENTS.md", "web");
    write(root, "docs/agents.md", "lower case");
    write(root, "empty/AGENTS.md", "");
    write(root, "node_modules/pkg/AGENTS.md", "vendor");
    write(root, "docs/README.md", "not a rule");

    let (files, _) = listed(root).await;
    let summary: Vec<(&str, bool, bool, bool)> = files
        .iter()
        .map(|f| {
            (
                f.relative_path.as_str(),
                f.effective,
                f.deprecated,
                f.editable,
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            (".stabledge/AGENTS.md", false, true, false),
            ("AGENTS.md", false, false, true),
            ("AGENTS.override.md", true, false, true),
            // 小写拼写照常生效（大小写不敏感），但标为旧名只读，提示改成规范拼写。
            ("docs/agents.md", true, true, false),
            ("empty/AGENTS.md", false, false, true),
            ("services/api/AGENTS.md", true, false, true),
            ("services/web/AGENTS.md", true, false, true),
            // 子目录里的已退役旧名是普通文档，不列。
        ]
    );
    let api = files
        .iter()
        .find(|f| f.relative_path == "services/api/AGENTS.md")
        .unwrap();
    assert_eq!(api.scope_root, "services/api");
    assert_eq!(api.content_hash, content_hash(b"api"));
}

#[tokio::test]
async fn retired_names_are_listed_as_deprecated_but_never_effective() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "AGENT.md", "root retired");
    write(root, "docs/api/management/agent.md", "api doc");
    write(root, ".stabledge/agent.md", "legacy retired");

    let (files, _) = listed(root).await;
    let paths: Vec<&str> = files.iter().map(|f| f.relative_path.as_str()).collect();
    // 根目录与根目录 `.stabledge/` 里的旧名列出；子目录里的不列。
    assert_eq!(paths, [".stabledge/agent.md", "AGENT.md"]);
    for file in &files {
        assert!(file.deprecated, "{}", file.relative_path);
        assert!(!file.editable, "{}", file.relative_path);
        assert!(!file.effective, "{}", file.relative_path);
    }
    assert!(check_readable("docs/api/management/agent.md").is_ok());
    assert!(check_editable("docs/api/management/agent.md").is_err());
}

#[tokio::test]
async fn retired_names_are_listed_only_at_the_member_root() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "agent.md", "root retired");
    write(root, "docs/x/agent.md", "plain doc");
    write(root, "docs/x/AGENTS.md", "nested rule");

    let (files, _) = listed(root).await;
    let summary: Vec<(&str, bool, bool, bool)> = files
        .iter()
        .map(|f| {
            (
                f.relative_path.as_str(),
                f.deprecated,
                f.editable,
                f.effective,
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("agent.md", true, false, false),
            ("docs/x/AGENTS.md", false, true, true),
        ]
    );
}

#[tokio::test]
async fn every_member_root_lists_its_own_retired_names() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    write(first.path(), "agent.md", "a");
    write(first.path(), "docs/agent.md", "doc");
    write(second.path(), "AGENT.md", "b");
    write(second.path(), "pkg/AGENTS.md", "nested");
    let members = [
        RuleMemberRoot {
            id: "ws-a".into(),
            name: "a".into(),
            root: RuleRoot::Local(first.path().to_path_buf()),
        },
        RuleMemberRoot {
            id: "ws-b".into(),
            name: "b".into(),
            root: RuleRoot::Local(second.path().to_path_buf()),
        },
    ];
    let scope = std::sync::Arc::new(crate::state::AccountScope::new(Default::default()));
    let keyring = std::sync::Arc::new(crate::security::ApiKeyStore::new(
        "stabledge-test-rule-admin".into(),
    ));
    let remote = ConnectionManager::new(scope, keyring);

    let listing = list(&remote, &members).await;
    let summary: Vec<(&str, &str, bool)> = listing
        .files
        .iter()
        .map(|f| (f.member_id.as_str(), f.relative_path.as_str(), f.deprecated))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("ws-a", "agent.md", true),
            ("ws-b", "AGENT.md", true),
            ("ws-b", "pkg/AGENTS.md", false),
        ]
    );
}

fn entry(directory: &str, name: &str, is_dir: bool) -> RemoteDirEntry {
    RemoteDirEntry {
        name: name.into(),
        path: format!("{directory}/{name}"),
        is_dir,
    }
}

/// 远端一个目录里会被列出的文件：(文件名, 是否已退役旧名)。
fn remote_listed(scope: &[&str], legacy: bool, names: &[&str]) -> Vec<(String, bool)> {
    let scope: Vec<String> = scope.iter().map(|s| s.to_string()).collect();
    let directory = format!("/srv/{}", scope.join("/"));
    let entries = names
        .iter()
        .map(|name| entry(&directory, name, false))
        .chain([entry(&directory, "sub", true)])
        .collect();
    let sorted = remote::sort_entries(&scope, legacy, entries);
    assert_eq!(sorted.directories.len(), 1);
    sorted
        .candidates
        .into_iter()
        .map(|(child, kind)| (child.name, kind.retired))
        .collect()
}

#[test]
fn remote_retired_names_are_listed_only_at_the_member_root() {
    let names = ["agent.md", "AGENTS.md", "README.md"];
    assert_eq!(
        remote_listed(&[], false, &names),
        [
            ("agent.md".to_string(), true),
            ("AGENTS.md".to_string(), false)
        ]
    );
    assert_eq!(
        remote_listed(&["docs", "x"], false, &names),
        [("AGENTS.md".to_string(), false)]
    );
    // 根目录 `.stabledge/` 里的旧名是根级旧规则位置，照常列出。
    assert_eq!(
        remote_listed(&[], true, &["agent.md"]),
        [("agent.md".to_string(), true)]
    );
}

#[test]
fn remote_member_roots_each_list_their_retired_names() {
    for (root, name) in [("/srv/a", "agent.md"), ("/srv/b", "AGENT.md")] {
        let sorted = remote::sort_entries(&[], false, vec![entry(root, name, false)]);
        let kinds: Vec<bool> = sorted.candidates.iter().map(|(_, k)| k.retired).collect();
        assert_eq!(kinds, [true], "{root}");
    }
}

#[tokio::test]
async fn saves_with_hash_check_and_rejects_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("sub")).unwrap();
    let empty = content_hash(b"");

    check_editable("sub/AGENTS.md").unwrap();
    local::write(root, "sub/AGENTS.md", "v1", false, &empty).unwrap();
    let again = local::write(root, "sub/AGENTS.md", "v1b", false, &empty).unwrap_err();
    assert!(again.starts_with(ERROR_CONFLICT), "{again}");

    let v1 = content_hash(b"v1");
    local::write(root, "sub/AGENTS.md", "v2", true, &v1).unwrap();
    let stale = local::write(root, "sub/AGENTS.md", "v3", true, &v1).unwrap_err();
    assert!(stale.starts_with(ERROR_CONFLICT), "{stale}");
    assert_eq!(
        std::fs::read_to_string(root.join("sub/AGENTS.md")).unwrap(),
        "v2"
    );
}

#[test]
fn only_formal_names_outside_protected_directories_are_editable() {
    assert!(check_editable("AGENTS.override.md").is_ok());
    for path in [
        "agent.md",
        "AGENT.md",
        "agents.md",
        ".stabledge/AGENTS.md",
        ".git/AGENTS.md",
        "README.md",
    ] {
        let error = check_editable(path).unwrap_err();
        assert!(error.starts_with(ERROR_READONLY), "{path}: {error}");
    }
    assert!(check_size(&"x".repeat(MAX_CONTENT_BYTES + 1)).is_err());
}

#[test]
fn path_traversal_is_rejected_for_read_and_write() {
    let dir = tempfile::tempdir().unwrap();
    for path in [
        "../AGENTS.md",
        "a/../AGENTS.md",
        "C:/AGENTS.md",
        "/AGENTS.md",
        "x/README.md",
    ] {
        assert!(check_readable(path).is_err(), "{path}");
    }
    assert!(check_readable(".stabledge/agents.md").is_ok());
    assert!(check_readable("deep/.stabledge/AGENTS.md").is_err());
    assert!(local::write(dir.path(), "../AGENTS.md", "x", false, &content_hash(b"")).is_err());
}

#[test]
fn reads_legacy_files_and_reports_missing_ones() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), ".stabledge/AGENTS.md", "legacy");
    let segments = check_readable(".stabledge/AGENTS.md").unwrap();
    assert_eq!(
        local::read(dir.path(), &segments).unwrap(),
        (true, "legacy".to_string())
    );
    let missing = check_readable("AGENTS.md").unwrap();
    assert_eq!(
        local::read(dir.path(), &missing).unwrap(),
        (false, String::new())
    );
}
