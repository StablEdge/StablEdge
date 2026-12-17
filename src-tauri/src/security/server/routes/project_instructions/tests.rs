use super::contracts::{
    combined_fingerprint, ruleset_revision, ProjectInstructionEntry, ProjectInstructionsResponse,
    ERROR_CHAIN_TOO_LARGE, ERROR_FILE_TOO_LARGE, ERROR_MEMBER_INVALID, ERROR_TARGET_INVALID,
    MAX_BYTES,
};
use super::discovery::discover_local;
use super::*;
use crate::security::thread_scope::ScopeMember;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

// 规则文件名主题（只认两个名字、退役名不加载）单独成文件：`tests/rule_names.rs`。
#[cfg(test)]
mod rule_names;

fn local_member(root: &Path) -> ProjectMemberRoot {
    ProjectMemberRoot::Local {
        member_id: "workspace-1".to_string(),
        member_name: "primary".to_string(),
        root: root.to_path_buf(),
    }
}

async fn discover_root(root: &Path) -> Result<ProjectInstructionsResponse, SecurityError> {
    let member = local_member(root);
    discover_local(&member, root, String::new(), &[], true).await
}

#[tokio::test]
async fn standard_root_file_overrides_stabledge_legacy_fallback() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir(dir.path().join(".stabledge"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join(".stabledge/AGENTS.md"), "default")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), "root")
        .await
        .unwrap();

    let found = discover_root(dir.path()).await.unwrap();

    assert_eq!(found.content, "root");
    assert_eq!(found.source_path, "AGENTS.md");
    assert_eq!(found.source_kind, "workspace_root");
    assert!(!found.deprecated_source);
    assert!(found.fingerprint.starts_with("sha256:"));
}

#[tokio::test]
async fn empty_root_file_falls_back_to_stabledge() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir(dir.path().join(".stabledge"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), "")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join(".stabledge/AGENTS.md"), "fallback")
        .await
        .unwrap();

    let found = discover_root(dir.path()).await.unwrap();

    assert_eq!(found.content, "fallback");
    assert_eq!(found.source_kind, "stabledge");
    assert!(found.deprecated_source);
}

#[tokio::test]
async fn oversized_file_is_rejected() {
    let dir = tempdir().unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), vec![b'x'; MAX_BYTES + 1])
        .await
        .unwrap();

    assert!(matches!(
        discover_root(dir.path()).await,
        Err(SecurityError::Validation(message)) if message.starts_with(ERROR_FILE_TOO_LARGE)
    ));
}

#[tokio::test]
async fn symlinked_instruction_file_is_rejected() {
    let dir = tempdir().unwrap();
    let real = dir.path().join("rules.md");
    tokio::fs::write(&real, "rules").await.unwrap();
    let link = dir.path().join("AGENTS.md");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real, &link).unwrap();
    #[cfg(windows)]
    if std::os::windows::fs::symlink_file(&real, &link).is_err() {
        return;
    }

    assert!(matches!(
        discover_root(dir.path()).await,
        Err(SecurityError::PathTraversal(path)) if path == "AGENTS.md"
    ));
}

#[tokio::test]
async fn target_path_loads_root_to_leaf_chain_and_ignores_sibling() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir_all(dir.path().join("services/api"))
        .await
        .unwrap();
    tokio::fs::create_dir_all(dir.path().join("services/web"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), "root")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("services/AGENTS.md"), "services")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("services/api/AGENTS.md"), "api")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("services/web/AGENTS.md"), "web")
        .await
        .unwrap();
    let member = local_member(dir.path());

    let found = discover_local(
        &member,
        dir.path(),
        "services/api/main.py".to_string(),
        &[
            "services".to_string(),
            "api".to_string(),
            "main.py".to_string(),
        ],
        false,
    )
    .await
    .unwrap();

    assert_eq!(found.content, "root\n\nservices\n\napi");
    assert_eq!(found.entries.len(), 3);
    assert_eq!(found.entries[0].relative_path, "AGENTS.md");
    assert_eq!(found.entries[1].scope_root, "services");
    assert_eq!(found.entries[2].relative_path, "services/api/AGENTS.md");
    assert_eq!(found.entries[2].depth, 2);
    assert_eq!(found.source_kind, "workspace_nested");
    assert_eq!(found.target_path, "services/api/main.py");
}

#[tokio::test]
async fn nested_override_wins_within_its_directory() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir_all(dir.path().join("src"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), "root")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("src/AGENTS.md"), "base")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("src/AGENTS.override.md"), "override")
        .await
        .unwrap();
    let member = local_member(dir.path());

    let found = discover_local(
        &member,
        dir.path(),
        "src/lib.rs".to_string(),
        &["src".to_string(), "lib.rs".to_string()],
        false,
    )
    .await
    .unwrap();

    assert_eq!(found.content, "root\n\noverride");
    assert_eq!(found.entries[1].relative_path, "src/AGENTS.override.md");
}

#[tokio::test]
async fn non_existing_target_uses_deepest_existing_ancestor() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir_all(dir.path().join("packages"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), "root")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("packages/AGENTS.md"), "packages")
        .await
        .unwrap();
    let member = local_member(dir.path());

    let found = discover_local(
        &member,
        dir.path(),
        "packages/new/src/main.ts".to_string(),
        &[
            "packages".to_string(),
            "new".to_string(),
            "src".to_string(),
            "main.ts".to_string(),
        ],
        false,
    )
    .await
    .unwrap();

    assert_eq!(found.content, "root\n\npackages");
    assert_eq!(found.entries.len(), 2);
}

#[tokio::test]
async fn existing_file_hinted_as_directory_scopes_to_its_parent() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir_all(dir.path().join("packages"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), "root")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("packages/AGENTS.md"), "packages")
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("packages/main.ts"), "code")
        .await
        .unwrap();
    let member = local_member(dir.path());

    let found = discover_local(
        &member,
        dir.path(),
        "packages/main.ts".to_string(),
        &["packages".to_string(), "main.ts".to_string()],
        true,
    )
    .await
    .unwrap();

    assert_eq!(found.content, "root\n\npackages");
}

#[tokio::test]
async fn existing_directory_hinted_as_file_includes_its_own_rules() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir_all(dir.path().join("packages"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("packages/AGENTS.md"), "packages")
        .await
        .unwrap();
    let member = local_member(dir.path());

    let found = discover_local(
        &member,
        dir.path(),
        "packages".to_string(),
        &["packages".to_string()],
        false,
    )
    .await
    .unwrap();

    assert_eq!(found.content, "packages");
}

#[tokio::test]
async fn file_in_the_middle_of_target_path_is_still_rejected() {
    let dir = tempdir().unwrap();
    tokio::fs::write(dir.path().join("main.ts"), "code")
        .await
        .unwrap();
    let member = local_member(dir.path());

    let error = discover_local(
        &member,
        dir.path(),
        "main.ts/inner".to_string(),
        &["main.ts".to_string(), "inner".to_string()],
        true,
    )
    .await
    .err()
    .expect("file ancestor must be rejected");

    assert!(error.to_string().contains(ERROR_TARGET_INVALID));
}

#[tokio::test]
async fn combined_chain_budget_is_enforced_without_truncation() {
    let dir = tempdir().unwrap();
    tokio::fs::create_dir_all(dir.path().join("src"))
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("AGENTS.md"), vec![b'a'; 20 * 1024])
        .await
        .unwrap();
    tokio::fs::write(dir.path().join("src/AGENTS.md"), vec![b'b'; 20 * 1024])
        .await
        .unwrap();
    let member = local_member(dir.path());

    let result = discover_local(
        &member,
        dir.path(),
        "src/lib.rs".to_string(),
        &["src".to_string(), "lib.rs".to_string()],
        false,
    )
    .await;

    assert!(matches!(
        result,
        Err(SecurityError::Validation(message)) if message.starts_with(ERROR_CHAIN_TOO_LARGE)
    ));
}

#[test]
fn target_normalization_rejects_absolute_alias_and_parent_paths() {
    for invalid in [
        "/etc/passwd",
        r"C:\repo\file.rs",
        "../file.rs",
        "member:/file.rs",
    ] {
        assert!(matches!(
            normalize_target_path(Some(invalid)),
            Err(SecurityError::Validation(message))
                if message.starts_with(ERROR_TARGET_INVALID)
        ));
    }
    assert_eq!(
        normalize_target_path(Some(r"src\lib.rs")).unwrap(),
        (
            "src/lib.rs".to_string(),
            vec!["src".to_string(), "lib.rs".to_string()]
        )
    );
}

#[test]
fn combined_fingerprint_matches_cross_language_vector() {
    let entries = vec![
        ProjectInstructionEntry {
            relative_path: "AGENTS.md".to_string(),
            source_kind: "workspace_root".to_string(),
            scope_root: ".".to_string(),
            depth: 0,
            content: "root".to_string(),
            content_hash: "sha256:4813494d137e1631bba301d5acab6e7bb7aa74ce1185d456565ef51d737677b2"
                .to_string(),
            byte_count: 4,
            deprecated_source: false,
        },
        ProjectInstructionEntry {
            relative_path: "src/AGENTS.override.md".to_string(),
            source_kind: "workspace_nested".to_string(),
            scope_root: "src".to_string(),
            depth: 1,
            content: "nested".to_string(),
            content_hash: "sha256:233562de1a0288b139c4fa40b7d189f806e906eeb048517aeb67f34ac0e2faf1"
                .to_string(),
            byte_count: 6,
            deprecated_source: false,
        },
    ];

    assert_eq!(
        combined_fingerprint("workspace-1", "src/main.py", &entries),
        "sha256:947cea64bc2585cd7dff75912b52f01e6c43c6bc699d02f0ffa939f305054f5e"
    );
    assert_eq!(
        ruleset_revision("workspace-1", &entries),
        "sha256:a8bd80114cba0ec7cb1e229716cd252f3d3479e0b8f36f0c7a015c8ec3c2e4f9"
    );
}

#[test]
fn member_selection_accepts_stable_id_and_alias_but_rejects_unknown() {
    let members = vec![
        ProjectMemberRoot::Local {
            member_id: "workspace-a".to_string(),
            member_name: "api".to_string(),
            root: PathBuf::from("/api"),
        },
        ProjectMemberRoot::Local {
            member_id: "workspace-b".to_string(),
            member_name: "web".to_string(),
            root: PathBuf::from("/web"),
        },
    ];
    assert_eq!(
        select_project_member(members.clone(), Some("workspace-b"))
            .unwrap()
            .unwrap()
            .member_name(),
        "web"
    );
    assert_eq!(
        select_project_member(members.clone(), Some("API"))
            .unwrap()
            .unwrap()
            .member_id(),
        "workspace-a"
    );
    assert!(matches!(
        select_project_member(members, Some("missing")),
        Err(SecurityError::Validation(message)) if message.starts_with(ERROR_MEMBER_UNKNOWN)
    ));
}

#[test]
fn composite_exposes_all_members_with_stable_ids() {
    let first = PathBuf::from("/primary");
    let scope = ThreadScope::Composite {
        name: "group".to_string(),
        members: vec![
            ScopeMember {
                workspace_uuid: "workspace-primary".to_string(),
                name: "primary".to_string(),
                path: first.clone(),
                kind: "local".to_string(),
                ssh_profile_id: None,
                role_description: String::new(),
            },
            ScopeMember {
                workspace_uuid: "workspace-secondary".to_string(),
                name: "secondary".to_string(),
                path: PathBuf::from("/secondary"),
                kind: "local".to_string(),
                ssh_profile_id: None,
                role_description: String::new(),
            },
        ],
    };

    let members = project_members(&scope, Some("group-workspace")).unwrap();
    assert_eq!(members.len(), 2);
    assert_eq!(
        members[0],
        ProjectMemberRoot::Local {
            member_id: "workspace-primary".to_string(),
            member_name: "primary".to_string(),
            root: first,
        }
    );
    assert_eq!(members[1].member_id(), "workspace-secondary");
}

#[test]
fn composite_primary_ssh_selects_remote_root() {
    let scope = ThreadScope::Composite {
        name: "group".to_string(),
        members: vec![ScopeMember {
            workspace_uuid: "workspace-remote".to_string(),
            name: "remote-primary".to_string(),
            path: PathBuf::from("/srv/project"),
            kind: WORKSPACE_KIND_SSH.to_string(),
            ssh_profile_id: Some("profile-1".to_string()),
            role_description: String::new(),
        }],
    };

    let members = project_members(&scope, Some("group-workspace")).unwrap();
    assert_eq!(
        members,
        vec![ProjectMemberRoot::Remote {
            member_id: "workspace-remote".to_string(),
            member_name: "remote-primary".to_string(),
            profile_id: "profile-1".to_string(),
            root: "/srv/project".to_string(),
        }]
    );
}

#[test]
fn composite_ssh_member_without_profile_fails_closed() {
    let scope = ThreadScope::Composite {
        name: "group".to_string(),
        members: vec![ScopeMember {
            workspace_uuid: "workspace-remote".to_string(),
            name: "remote".to_string(),
            path: PathBuf::from("/srv/project"),
            kind: WORKSPACE_KIND_SSH.to_string(),
            ssh_profile_id: None,
            role_description: String::new(),
        }],
    };

    assert!(matches!(
        project_members(&scope, Some("group-workspace")),
        Err(SecurityError::Validation(message))
            if message.starts_with(ERROR_MEMBER_INVALID)
    ));
}

#[test]
fn global_and_unknown_do_not_select_project() {
    assert!(project_members(&ThreadScope::Global, None)
        .unwrap()
        .is_empty());
    assert!(project_members(&ThreadScope::Unknown, None)
        .unwrap()
        .is_empty());
}
