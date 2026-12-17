use super::{
    candidates::CandidateKind, ignored_directory, join_relative, listed_candidate, FoundFile,
    ERROR_CONFLICT, ERROR_INVALID, ERROR_UNAVAILABLE, LEGACY_DIR, MAX_DIRECTORIES, MAX_RULE_FILES,
};
use crate::remote::sftp::RemoteDirEntry;
use crate::remote::{sftp, ConnectionManager};
use crate::security::rule_proposal::constants::MAX_CONTENT_BYTES;
use crate::security::rule_proposal::remote_io;
use russh_sftp::client::SftpSession;
use std::sync::Arc;

async fn open(
    remote: &ConnectionManager,
    profile_id: &str,
) -> Result<
    (
        Arc<crate::remote::connection::RemoteSession>,
        Arc<SftpSession>,
    ),
    String,
> {
    let session = remote
        .session(profile_id)
        .await
        .map_err(|error| format!("{ERROR_UNAVAILABLE}: remote session: {error}"))?;
    let sftp_session = session
        .sftp()
        .await
        .map_err(|error| format!("{ERROR_UNAVAILABLE}: remote sftp: {error}"))?;
    Ok((session, sftp_session))
}

fn normalized_root(root: &str) -> String {
    let trimmed = root.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 一次目录列举的分拣结果：要读的候选文件与待下探的子目录（名称、路径）。
#[derive(Default)]
pub(super) struct Sorted {
    pub(super) candidates: Vec<(RemoteDirEntry, CandidateKind)>,
    pub(super) directories: Vec<(String, String)>,
}

/// 按文件名与所在目录分拣目录项（纯函数，不碰 SFTP）；已退役旧名只在成员根列出。
pub(super) fn sort_entries(scope: &[String], legacy: bool, listed: Vec<RemoteDirEntry>) -> Sorted {
    let mut sorted = Sorted::default();
    for child in listed {
        if child.is_dir {
            sorted.directories.push((child.name, child.path));
        } else if let Some(kind) = listed_candidate(scope, &child.name, legacy) {
            sorted.candidates.push((child, kind));
        }
    }
    sorted
}

async fn collect(
    sftp_session: &SftpSession,
    directory: &str,
    scope: &[String],
    legacy: bool,
    found: &mut Vec<FoundFile>,
    complete: &mut bool,
) -> Vec<(String, String)> {
    let Ok(listed) = sftp::list_dir(sftp_session, directory).await else {
        *complete = false;
        return Vec::new();
    };
    let Sorted {
        candidates,
        directories,
    } = sort_entries(scope, legacy, listed);
    for (child, kind) in candidates {
        let Ok(meta) = sftp::symlink_stat(sftp_session, &child.path).await else {
            continue;
        };
        if meta.is_symlink || !meta.is_file {
            continue;
        }
        if meta.size as usize > MAX_CONTENT_BYTES {
            *complete = false;
            continue;
        }
        let bytes = sftp::read_bytes(sftp_session, &child.path)
            .await
            .unwrap_or_default();
        let relative_path = if legacy {
            format!("{LEGACY_DIR}/{}", child.name)
        } else {
            join_relative(scope, &child.name)
        };
        found.push(FoundFile {
            scope: scope.to_vec(),
            relative_path,
            rank: kind.rank,
            deprecated: kind.deprecated,
            editable: !kind.deprecated,
            retired: kind.retired,
            bytes,
        });
    }
    directories
}

pub(super) async fn scan(
    remote: &ConnectionManager,
    profile_id: &str,
    root: &str,
) -> Result<(Vec<FoundFile>, bool), String> {
    let (_session, sftp_session) = open(remote, profile_id).await?;
    let mut stack = vec![(normalized_root(root), Vec::<String>::new())];
    let mut found = Vec::new();
    let mut complete = true;
    let mut visited = 0usize;
    while let Some((directory, scope)) = stack.pop() {
        if visited >= MAX_DIRECTORIES || found.len() >= MAX_RULE_FILES {
            complete = false;
            break;
        }
        visited += 1;
        let directories = collect(
            &sftp_session,
            &directory,
            &scope,
            false,
            &mut found,
            &mut complete,
        )
        .await;
        let mut children = Vec::new();
        for (name, path) in directories {
            if ignored_directory(&name) {
                continue;
            }
            let Ok(meta) = sftp::symlink_stat(&sftp_session, &path).await else {
                continue;
            };
            if meta.is_symlink || !meta.is_dir {
                continue;
            }
            if name == LEGACY_DIR {
                if scope.is_empty() {
                    collect(
                        &sftp_session,
                        &path,
                        &scope,
                        true,
                        &mut found,
                        &mut complete,
                    )
                    .await;
                }
                continue;
            }
            let mut child_scope = scope.clone();
            child_scope.push(name);
            children.push((path, child_scope));
        }
        children.sort_by(|a, b| b.1.cmp(&a.1));
        stack.extend(children);
    }
    Ok((found, complete))
}

pub(super) async fn read(
    remote: &ConnectionManager,
    profile_id: &str,
    root: &str,
    segments: &[String],
) -> Result<(bool, String), String> {
    let (_session, sftp_session) = open(remote, profile_id).await?;
    let target = sftp::join_remote(&normalized_root(root), &segments.join("/"));
    if !sftp::exists(&sftp_session, &target)
        .await
        .map_err(|error| format!("{ERROR_UNAVAILABLE}: {error}"))?
    {
        return Ok((false, String::new()));
    }
    let meta = sftp::symlink_stat(&sftp_session, &target)
        .await
        .map_err(|error| format!("{ERROR_UNAVAILABLE}: {error}"))?;
    if meta.is_symlink || !meta.is_file {
        return Err(format!("{ERROR_INVALID}: rule file must be a regular file"));
    }
    if meta.size as usize > MAX_CONTENT_BYTES {
        return Err(format!(
            "{ERROR_INVALID}: rule file exceeds {MAX_CONTENT_BYTES} bytes"
        ));
    }
    remote_io::read_target(&sftp_session, &target).await
}

pub(super) async fn write(
    remote: &ConnectionManager,
    profile_id: &str,
    root: &str,
    relative_path: &str,
    content: &str,
    expected_exists: bool,
    expected_hash: &str,
) -> Result<(), String> {
    let (session, sftp_session) = open(remote, profile_id).await?;
    if !matches!(
        session.remote_os().await.as_str(),
        "Linux" | "Darwin" | "FreeBSD"
    ) {
        return Err(format!(
            "{ERROR_UNAVAILABLE}: remote rule editing requires a POSIX host"
        ));
    }
    let target = remote_io::validated_target(&sftp_session, root, relative_path).await?;
    if !remote_io::current_matches(&sftp_session, &target, expected_exists, expected_hash).await? {
        return Err(format!(
            "{ERROR_CONFLICT}: the file changed after it was opened"
        ));
    }
    remote_io::atomic_write(&session, &sftp_session, &target, content).await
}
