use super::contracts::{
    ProjectInstructionEntry, ProjectInstructionIndexEntry, ProjectInstructionsResponse,
    ProjectMemberRoot,
};
use super::discovery::discover_local_directory;
use super::remote_index::remote_index;
use super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::path_norm::path_starts_with;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::time::Instant;

pub(super) const MAX_INDEX_DIRECTORIES: usize = 20_000;
/// Sidecar 对 `/secure/project-instructions/read` 的读超时是 15s，且同一请求还要先做目标作用域解析；
/// 索引扫描必须在预算内返回不完整结果，而不是让整个请求超时。
const INDEX_SCAN_BUDGET: Duration = Duration::from_secs(6);
pub(super) const MAX_INDEX_RULES: usize = 512;
pub(super) const IGNORED_DIRECTORIES: [&str; 9] = [
    ".git",
    ".cache",
    ".next",
    ".venv",
    "build",
    "dist",
    "node_modules",
    "target",
    "venv",
];

pub(super) struct IndexSnapshot {
    pub(super) complete: bool,
    pub(super) entries: Vec<ProjectInstructionIndexEntry>,
}

pub(super) fn ignored_directory(name: &str) -> bool {
    IGNORED_DIRECTORIES
        .iter()
        .any(|candidate| name.eq_ignore_ascii_case(candidate))
}

pub(super) fn index_entry(
    member: &ProjectMemberRoot,
    entry: ProjectInstructionEntry,
) -> ProjectInstructionIndexEntry {
    ProjectInstructionIndexEntry {
        member_id: member.member_id().to_string(),
        member_name: member.member_name().to_string(),
        relative_path: entry.relative_path,
        source_kind: entry.source_kind,
        scope_root: entry.scope_root,
        depth: entry.depth,
        content_hash: entry.content_hash,
        byte_count: entry.byte_count,
        deprecated_source: entry.deprecated_source,
    }
}

fn update_hash_field(hasher: &mut Sha256, value: &str) {
    hasher.update((value.len() as u64).to_be_bytes());
    hasher.update(value.as_bytes());
}

fn index_revision(complete: bool, entries: &[ProjectInstructionIndexEntry]) -> String {
    let mut hasher = Sha256::new();
    update_hash_field(&mut hasher, "stabledge-project-instruction-index-v1");
    update_hash_field(&mut hasher, if complete { "1" } else { "0" });
    for entry in entries {
        update_hash_field(&mut hasher, &entry.member_id);
        update_hash_field(&mut hasher, &entry.member_name);
        update_hash_field(&mut hasher, &entry.relative_path);
        update_hash_field(&mut hasher, &entry.source_kind);
        update_hash_field(&mut hasher, &entry.scope_root);
        update_hash_field(&mut hasher, &entry.depth.to_string());
        update_hash_field(&mut hasher, &entry.content_hash);
        update_hash_field(&mut hasher, &entry.byte_count.to_string());
        update_hash_field(&mut hasher, if entry.deprecated_source { "1" } else { "0" });
    }
    format!("sha256:{:x}", hasher.finalize())
}

async fn local_index(
    member: &ProjectMemberRoot,
    root: &Path,
    deadline: Instant,
) -> Result<IndexSnapshot, SecurityError> {
    let canonical_root = root.canonicalize()?;
    let mut stack = vec![(canonical_root.clone(), Vec::<String>::new())];
    let mut entries = Vec::new();
    let mut visited = 0usize;
    let mut complete = true;

    while let Some((directory, scope)) = stack.pop() {
        if visited >= MAX_INDEX_DIRECTORIES
            || entries.len() >= MAX_INDEX_RULES
            || Instant::now() >= deadline
        {
            complete = false;
            break;
        }
        visited += 1;
        let metadata = match tokio::fs::symlink_metadata(&directory).await {
            Ok(value) => value,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            complete = false;
            continue;
        }
        let canonical_directory = match directory.canonicalize() {
            Ok(value) if path_starts_with(&value, &canonical_root) => value,
            _ => {
                complete = false;
                continue;
            }
        };
        if let Some(entry) =
            discover_local_directory(&canonical_root, &canonical_directory, &scope, scope.len())
                .await?
        {
            entries.push(index_entry(member, entry));
        }

        let mut children = Vec::<(PathBuf, Vec<String>)>::new();
        let mut read_dir = match tokio::fs::read_dir(&canonical_directory).await {
            Ok(value) => value,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        while let Some(child) = read_dir.next_entry().await? {
            let name = child.file_name().to_string_lossy().into_owned();
            if ignored_directory(&name) {
                complete = false;
                continue;
            }
            let metadata = tokio::fs::symlink_metadata(child.path()).await?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                continue;
            }
            let mut child_scope = scope.clone();
            child_scope.push(name);
            children.push((child.path(), child_scope));
        }
        children.sort_by(|left, right| left.1.cmp(&right.1));
        stack.extend(children.into_iter().rev());
    }

    entries.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok(IndexSnapshot { complete, entries })
}

pub(super) async fn attach_workspace_index(
    state: &SecurityState,
    members: &[ProjectMemberRoot],
    response: &mut ProjectInstructionsResponse,
) -> Result<(), SecurityError> {
    let mut complete = true;
    let mut entries = Vec::new();
    let deadline = Instant::now() + INDEX_SCAN_BUDGET;
    // 单次 SFTP 往返卡住时循环内的预算检查不会触发，外层再兜一道硬上限。
    let hard_deadline = deadline + Duration::from_secs(2);
    for member in members {
        let scan = async {
            match member {
                ProjectMemberRoot::Local { root, .. } => local_index(member, root, deadline).await,
                ProjectMemberRoot::Remote {
                    profile_id, root, ..
                } => remote_index(state, member, profile_id, root, deadline).await,
            }
        };
        let snapshot_result = match tokio::time::timeout_at(hard_deadline, scan).await {
            Ok(result) => result,
            Err(_) => Err(SecurityError::Validation(
                "project instruction index scan timed out".to_string(),
            )),
        };
        let snapshot = match snapshot_result {
            Ok(snapshot) => snapshot,
            Err(_error) => {
                complete = false;
                tracing::warn!(
                    member_id = member.member_id(),
                    "project instruction index member scan incomplete"
                );
                continue;
            }
        };
        complete &= snapshot.complete;
        entries.extend(snapshot.entries);
    }
    entries.sort_by(|left, right| {
        left.member_id
            .cmp(&right.member_id)
            .then_with(|| left.relative_path.cmp(&right.relative_path))
    });
    response.index_revision = index_revision(complete, &entries);
    response.index_complete = complete;
    response.index = entries;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn local_index_is_workspace_wide_deterministic_and_content_sensitive() {
        let root = tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("services/api")).unwrap();
        std::fs::create_dir_all(root.path().join("services/web")).unwrap();
        std::fs::create_dir_all(root.path().join("node_modules/pkg")).unwrap();
        std::fs::write(root.path().join("AGENTS.md"), "root").unwrap();
        std::fs::write(root.path().join("services/api/AGENTS.md"), "api").unwrap();
        std::fs::write(
            root.path().join("services/web/AGENTS.override.md"),
            "web override",
        )
        .unwrap();
        std::fs::write(root.path().join("services/web/AGENTS.md"), "ignored").unwrap();
        std::fs::write(root.path().join("node_modules/pkg/AGENTS.md"), "vendor").unwrap();
        let member = ProjectMemberRoot::Local {
            member_id: "workspace-a".to_string(),
            member_name: "a".to_string(),
            root: root.path().to_path_buf(),
        };

        let deadline = Instant::now() + INDEX_SCAN_BUDGET;
        let first = local_index(&member, root.path(), deadline).await.unwrap();
        let paths = first
            .entries
            .iter()
            .map(|entry| entry.relative_path.as_str())
            .collect::<Vec<_>>();
        assert!(!first.complete);
        assert_eq!(
            paths,
            vec![
                "AGENTS.md",
                "services/api/AGENTS.md",
                "services/web/AGENTS.override.md"
            ]
        );

        let first_revision = index_revision(first.complete, &first.entries);
        std::fs::write(root.path().join("services/api/AGENTS.md"), "api changed").unwrap();
        let second = local_index(&member, root.path(), deadline).await.unwrap();
        assert_ne!(
            first_revision,
            index_revision(second.complete, &second.entries)
        );
    }

    #[tokio::test]
    async fn local_index_returns_incomplete_when_budget_is_exhausted() {
        let root = tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("services/api")).unwrap();
        std::fs::write(root.path().join("AGENTS.md"), "root").unwrap();
        std::fs::write(root.path().join("services/api/AGENTS.md"), "api").unwrap();
        let member = ProjectMemberRoot::Local {
            member_id: "workspace-a".to_string(),
            member_name: "a".to_string(),
            root: root.path().to_path_buf(),
        };

        let snapshot = local_index(&member, root.path(), Instant::now())
            .await
            .unwrap();
        assert!(!snapshot.complete);
        assert!(snapshot.entries.is_empty());
    }

    #[test]
    fn index_revision_matches_cross_language_vector() {
        let entries = vec![
            ProjectInstructionIndexEntry {
                member_id: "workspace-a".to_string(),
                member_name: "api".to_string(),
                relative_path: "AGENTS.md".to_string(),
                source_kind: "workspace_root".to_string(),
                scope_root: ".".to_string(),
                depth: 0,
                content_hash: format!("sha256:{}", "a".repeat(64)),
                byte_count: 12,
                deprecated_source: false,
            },
            ProjectInstructionIndexEntry {
                member_id: "workspace-b".to_string(),
                member_name: "web".to_string(),
                relative_path: "src/AGENTS.override.md".to_string(),
                source_kind: "workspace_nested".to_string(),
                scope_root: "src".to_string(),
                depth: 1,
                content_hash: format!("sha256:{}", "b".repeat(64)),
                byte_count: 34,
                deprecated_source: false,
            },
        ];
        assert_eq!(
            index_revision(true, &entries),
            "sha256:f338146169f7654c78f6a8af6a665d9a2b68f68a4200e74dc67559c8252cd120"
        );
    }
}
