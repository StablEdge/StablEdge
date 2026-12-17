//! 规则文件名：只认 `AGENTS.md` / `AGENTS.override.md`（大小写不敏感），
//! 已退役的 `AGENT.md` / `agent.md` 不加载。

use super::{discover_local, discover_root, local_member};
use tempfile::tempdir;

#[tokio::test]
async fn standard_agents_file_wins_over_legacy_alias() {
    let dir = tempdir().unwrap();
    for (name, content) in [("AGENT.md", "first"), ("AGENTS.md", "second")] {
        tokio::fs::write(dir.path().join(name), content)
            .await
            .unwrap();
    }
    let found = discover_root(dir.path()).await.unwrap();
    assert_eq!(found.source_path, "AGENTS.md");
    assert_eq!(found.content, "second");
    assert!(!found.deprecated_source);
}

#[tokio::test]
async fn standard_override_wins_over_standard_agents_file() {
    let dir = tempdir().unwrap();
    for (name, content) in [("AGENTS.md", "base"), ("AGENTS.override.md", "override")] {
        tokio::fs::write(dir.path().join(name), content)
            .await
            .unwrap();
    }
    let found = discover_root(dir.path()).await.unwrap();
    assert_eq!(found.source_path, "AGENTS.override.md");
    assert_eq!(found.content, "override");
    assert!(!found.deprecated_source);
}

#[tokio::test]
async fn retired_agent_md_names_are_not_loaded() {
    for name in ["AGENT.md", "agent.md"] {
        let dir = tempdir().unwrap();
        tokio::fs::write(dir.path().join(name), "retired")
            .await
            .unwrap();
        tokio::fs::create_dir(dir.path().join(".stabledge"))
            .await
            .unwrap();
        tokio::fs::write(dir.path().join(".stabledge").join(name), "retired")
            .await
            .unwrap();

        let found = discover_root(dir.path()).await.unwrap();

        assert!(!found.configured, "{name}");
        assert!(found.entries.is_empty(), "{name}");
    }
}

#[tokio::test]
async fn nested_retired_name_is_not_loaded_but_lowercase_agents_md_is() {
    let dir = tempdir().unwrap();
    let api = dir.path().join("docs/api/management");
    tokio::fs::create_dir_all(&api).await.unwrap();
    tokio::fs::write(api.join("agent.md"), "api doc")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("docs/agents.md"), "docs rules")
        .await
        .unwrap();
    let member = local_member(dir.path());
    let segments = ["docs", "api", "management", "agent.md"].map(String::from);

    let found = discover_local(&member, dir.path(), segments.join("/"), &segments, false)
        .await
        .unwrap();

    assert_eq!(found.entries.len(), 1);
    assert_eq!(found.entries[0].relative_path, "docs/agents.md");
    assert_eq!(found.content, "docs rules");
    // 非规范拼写照常生效，但标为旧名，提示改成 `AGENTS.md`。
    assert!(found.deprecated_source);
}
