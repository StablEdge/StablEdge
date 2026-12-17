//! 远端成员的全工作区规则索引：优先一次远端 `find`（见 [`super::remote_find`]），
//! 不可用时回退到逐目录 SFTP 扫描。两条路径产出同一 [`IndexSnapshot`] 结构，
//! 且都受同一 `deadline` 与 [`MAX_INDEX_RULES`] 约束。

use super::contracts::ProjectMemberRoot;
use super::discovery::{discover_remote_directory, remote_error};
use super::index::{
    ignored_directory, index_entry, IndexSnapshot, MAX_INDEX_DIRECTORIES, MAX_INDEX_RULES,
};
use super::remote_find::{find_rule_scopes, FindListing, FindOutcome};
use super::remote_index_cache::index_with_cache;
use super::SecurityState;
use crate::remote::constants::REMOTE_DIR_ENTRIES_MAX;
use crate::remote::sftp;
use crate::security::error::SecurityError;
use russh_sftp::client::SftpSession;
use tokio::time::Instant;

const REMOTE_ROOT: &str = "/";

fn normalized_root(root: &str) -> String {
    let trimmed = root.trim_end_matches('/');
    if trimmed.is_empty() {
        REMOTE_ROOT.to_string()
    } else {
        trimmed.to_string()
    }
}

fn scope_directory(root: &str, scope: &[String]) -> String {
    scope.iter().fold(root.to_string(), |path, segment| {
        sftp::join_remote(&path, segment)
    })
}

/// 同一 SSH profile 与根在缓存有效期内直接复用索引，不触发远端扫描（见 [`index_with_cache`]）。
pub(super) async fn remote_index(
    state: &SecurityState,
    member: &ProjectMemberRoot,
    profile_id: &str,
    root: &str,
    deadline: Instant,
) -> Result<IndexSnapshot, SecurityError> {
    let root = normalized_root(root);
    index_with_cache(profile_id, &root, member, || {
        scan_remote_index(state, member, profile_id, root.clone(), deadline)
    })
    .await
}

async fn scan_remote_index(
    state: &SecurityState,
    member: &ProjectMemberRoot,
    profile_id: &str,
    root: String,
    deadline: Instant,
) -> Result<IndexSnapshot, SecurityError> {
    let session = state
        .remote
        .sftp(profile_id)
        .await
        .map_err(|error| remote_error("project instruction index sftp", error))?;
    // 根本身是符号链接或非目录时 find 会静默产出空结果；交给逐目录扫描按原口径标记不完整。
    let root_is_directory = matches!(
        sftp::symlink_stat(&session, &root).await,
        Ok(metadata) if metadata.is_dir && !metadata.is_symlink
    );
    if root_is_directory {
        let ssh = state
            .remote
            .session(profile_id)
            .await
            .map_err(|error| remote_error("project instruction index ssh", error))?;
        match find_rule_scopes(&ssh, &root, deadline).await {
            FindOutcome::Listing(listing) => {
                return index_from_listing(&session, member, &root, listing, deadline).await;
            }
            FindOutcome::Fallback(reason) => tracing::info!(
                profile_id,
                reason = reason.as_str(),
                "project instruction index find unavailable; falling back to sftp scan"
            ),
        }
    }
    sftp_scan_index(&session, member, root, deadline).await
}

/// 只对 find 命中的目录读取规则；根目录始终参与，以覆盖仅根层生效的旧版候选。
async fn index_from_listing(
    session: &SftpSession,
    member: &ProjectMemberRoot,
    root: &str,
    listing: FindListing,
    deadline: Instant,
) -> Result<IndexSnapshot, SecurityError> {
    let mut scopes = listing.rule_scopes;
    scopes.insert(Vec::new());
    let mut entries = Vec::new();
    let mut complete = !listing.pruned_ignored;
    for scope in scopes {
        if entries.len() >= MAX_INDEX_RULES || Instant::now() >= deadline {
            complete = false;
            break;
        }
        let directory = scope_directory(root, &scope);
        if let Some(entry) =
            discover_remote_directory(session, &directory, &scope, scope.len()).await?
        {
            entries.push(index_entry(member, entry));
        }
    }
    entries.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok(IndexSnapshot { complete, entries })
}

async fn sftp_scan_index(
    session: &SftpSession,
    member: &ProjectMemberRoot,
    root: String,
    deadline: Instant,
) -> Result<IndexSnapshot, SecurityError> {
    let mut stack = vec![(root, Vec::<String>::new())];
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
        let directory_metadata = match sftp::symlink_stat(session, &directory).await {
            Ok(value) => value,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        if directory_metadata.is_symlink || !directory_metadata.is_dir {
            complete = false;
            continue;
        }
        if let Some(entry) =
            discover_remote_directory(session, &directory, &scope, scope.len()).await?
        {
            entries.push(index_entry(member, entry));
        }
        let listed = match sftp::list_dir(session, &directory).await {
            Ok(value) => value,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        if listed.len() >= REMOTE_DIR_ENTRIES_MAX {
            complete = false;
        }
        let mut children = Vec::new();
        for child in listed {
            if !child.is_dir {
                continue;
            }
            if Instant::now() >= deadline {
                complete = false;
                break;
            }
            if ignored_directory(&child.name) {
                complete = false;
                continue;
            }
            let metadata = sftp::symlink_stat(session, &child.path)
                .await
                .map_err(|error| remote_error("project instruction index lstat", error))?;
            if metadata.is_symlink || !metadata.is_dir {
                continue;
            }
            let mut child_scope = scope.clone();
            child_scope.push(child.name);
            children.push((child.path, child_scope));
        }
        children.sort_by(|left, right| left.1.cmp(&right.1));
        stack.extend(children.into_iter().rev());
    }

    entries.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok(IndexSnapshot { complete, entries })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_root_trims_trailing_separators_and_keeps_filesystem_root() {
        assert_eq!(normalized_root("/srv/proj/"), "/srv/proj");
        assert_eq!(normalized_root("/srv/my proj"), "/srv/my proj");
        assert_eq!(normalized_root("/"), REMOTE_ROOT);
        assert_eq!(normalized_root("//"), REMOTE_ROOT);
    }

    #[test]
    fn scope_directory_joins_segments_under_root() {
        let scope = vec!["services".to_string(), "api v2".to_string()];
        assert_eq!(scope_directory("/srv/p", &scope), "/srv/p/services/api v2");
        assert_eq!(scope_directory("/", &scope), "/services/api v2");
        assert_eq!(scope_directory("/srv/p", &[]), "/srv/p");
    }
}
