//! 列出目录项供规则文件名匹配（见 `names.rs`）：规则发现、提案影响检查共用。
//!
//! 文件名大小写不敏感，因此按目录项匹配，而不是逐个探测固定拼写。目录不可列举
//! 或远端目录项被截断时，退回按规范拼写探测，保证 `AGENTS.md` / `AGENTS.override.md` 不被漏掉。

use super::constants::FORMAL_FILE_NAMES;
use crate::remote::constants::REMOTE_DIR_ENTRIES_MAX;
use crate::remote::{sftp, RemoteError};
use russh_sftp::client::SftpSession;
use std::path::Path;

fn probe_local(directory: &Path) -> Vec<String> {
    FORMAL_FILE_NAMES
        .iter()
        .filter(|formal| std::fs::symlink_metadata(directory.join(formal)).is_ok())
        .map(|formal| formal.to_string())
        .collect()
}

/// 本地目录的文件名；目录不存在时为空，不可列举时退回规范拼写探测。
pub fn local_names(directory: &Path) -> std::io::Result<Vec<String>> {
    match std::fs::read_dir(directory) {
        Ok(entries) => Ok(entries
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Ok(probe_local(directory)),
    }
}

/// [`local_names`] 的异步版本（在阻塞线程池里列目录）。
pub async fn local_names_async(directory: &Path) -> std::io::Result<Vec<String>> {
    let directory = directory.to_path_buf();
    tokio::task::spawn_blocking(move || local_names(&directory))
        .await
        .map_err(std::io::Error::other)?
}

/// 远端目录的文件名。列举失败或目录项达到上限时补探规范拼写。
pub async fn remote_names(
    session: &SftpSession,
    directory: &str,
) -> Result<Vec<String>, RemoteError> {
    let listed = sftp::list_dir(session, directory).await.ok();
    let truncated = listed
        .as_ref()
        .is_none_or(|entries| entries.len() >= REMOTE_DIR_ENTRIES_MAX);
    let mut names = listed
        .unwrap_or_default()
        .into_iter()
        .map(|entry| entry.name)
        .collect::<Vec<_>>();
    if truncated {
        for formal in FORMAL_FILE_NAMES {
            if !names.iter().any(|name| name == formal)
                && sftp::exists(session, &sftp::join_remote(directory, formal)).await?
            {
                names.push(formal.to_string());
            }
        }
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_names_lists_actual_spelling_and_tolerates_missing_directory() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("agents.md"), "x").unwrap();
        std::fs::write(dir.path().join("agent.md"), "x").unwrap();
        let mut names = local_names(dir.path()).unwrap();
        names.sort();
        assert_eq!(names, ["agent.md", "agents.md"]);
        assert!(local_names(&dir.path().join("missing")).unwrap().is_empty());
    }
}
