//! `fs_transfer` 的端点解析、目录扫描与流式复制实现。

use super::fs_dispatch::{remote_profile_for, sftp_for};
use super::fs_transfer::ProgressTracker;
use super::types::fs_err;
use crate::commands::error::{CommandResult, SerializableError};
use crate::remote::sftp::{join_remote, remote_file_name};
use crate::remote::SftpGuard;
use crate::state::AppState;
use russh_sftp::protocol::OpenFlags;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const OP: &str = "fs_transfer_paths";
const COPY_BUFFER_BYTES: usize = 256 * 1024;

pub(super) enum Endpoint {
    Local,
    Remote { profile_id: String, sftp: SftpGuard },
}

impl Endpoint {
    pub(super) fn same_location(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Local, Self::Local) => true,
            (
                Self::Remote {
                    profile_id: left, ..
                },
                Self::Remote {
                    profile_id: right, ..
                },
            ) => left == right,
            _ => false,
        }
    }
}

#[derive(Debug)]
pub(super) struct TransferItem {
    pub source: String,
    pub relative_segments: Vec<String>,
    pub is_dir: bool,
    pub size: u64,
}

pub(super) async fn endpoint_for(
    state: &AppState,
    raw_path: &str,
) -> CommandResult<(Endpoint, String)> {
    endpoint_for_with_inbound(state, raw_path, false).await
}

/// 解析传输源。目标为远程时允许本机任意已存在路径（资源管理器拖入 SSH 工作区）。
pub(super) async fn endpoint_for_source(
    state: &AppState,
    raw_path: &str,
    dest_is_remote: bool,
) -> CommandResult<(Endpoint, String)> {
    endpoint_for_with_inbound(state, raw_path, dest_is_remote).await
}

async fn endpoint_for_with_inbound(
    state: &AppState,
    raw_path: &str,
    allow_inbound_local: bool,
) -> CommandResult<(Endpoint, String)> {
    if let Some(profile_id) = remote_profile_for(state, raw_path).await {
        let sftp = sftp_for(state, &profile_id).await?;
        return Ok((Endpoint::Remote { profile_id, sftp }, raw_path.to_string()));
    }
    match state
        .fs_guard
        .read()
        .await
        .validate_path(raw_path)
        .map_err(|error| SerializableError::validation(format!("{OP}: {error}")))
    {
        Ok(normalized) => Ok((Endpoint::Local, normalized.to_string_lossy().to_string())),
        Err(error) => {
            if allow_inbound_local {
                if let Some(local) = inbound_local_source(Path::new(raw_path)) {
                    return Ok((Endpoint::Local, local.to_string_lossy().to_string()));
                }
            }
            Err(error)
        }
    }
}

/// 本机已存在的文件/目录可作为拖入远程工作区的源（不要求落在当前本地 allowlist）。
pub(super) fn inbound_local_source(path: &Path) -> Option<PathBuf> {
    if !path.exists() {
        return None;
    }
    Some(path.canonicalize().unwrap_or_else(|_| path.to_path_buf()))
}

pub(super) fn source_name(endpoint: &Endpoint, path: &str) -> CommandResult<String> {
    let name = match endpoint {
        Endpoint::Local => Path::new(path)
            .file_name()
            .map(|value| value.to_string_lossy().to_string()),
        Endpoint::Remote { .. } => remote_file_name(path).map(str::to_string),
    };
    name.ok_or_else(|| SerializableError::validation(format!("{OP}: 源路径缺少文件名: {path}")))
}

fn local_join(root: &str, segments: &[String]) -> String {
    let mut path = PathBuf::from(root);
    for segment in segments {
        path.push(segment);
    }
    path.to_string_lossy().to_string()
}

fn remote_join(root: &str, segments: &[String]) -> String {
    segments.iter().fold(root.to_string(), |path, segment| {
        join_remote(&path, segment)
    })
}

pub(super) fn endpoint_join(endpoint: &Endpoint, root: &str, segments: &[String]) -> String {
    match endpoint {
        Endpoint::Local => local_join(root, segments),
        Endpoint::Remote { .. } => remote_join(root, segments),
    }
}

async fn endpoint_exists(endpoint: &Endpoint, path: &str) -> CommandResult<bool> {
    match endpoint {
        Endpoint::Local => Ok(tokio::fs::try_exists(path)
            .await
            .map_err(|error| fs_err(OP, "exists", error))?),
        Endpoint::Remote { sftp, .. } => sftp
            .try_exists(path)
            .await
            .map_err(|error| fs_err(OP, "remote_exists", error)),
    }
}

fn split_name(name: &str) -> (String, String) {
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem.to_string(), format!(".{extension}")),
        _ => (name.to_string(), String::new()),
    }
}

pub(super) async fn unique_destination(
    endpoint: &Endpoint,
    dest_dir: &str,
    name: &str,
    reserved: &HashSet<String>,
) -> CommandResult<String> {
    let candidate = endpoint_join(endpoint, dest_dir, &[name.to_string()]);
    if !reserved.contains(&candidate) && !endpoint_exists(endpoint, &candidate).await? {
        return Ok(candidate);
    }
    let (stem, extension) = split_name(name);
    for index in 1u32.. {
        let renamed = format!("{stem} ({index}){extension}");
        let candidate = endpoint_join(endpoint, dest_dir, &[renamed]);
        if !reserved.contains(&candidate) && !endpoint_exists(endpoint, &candidate).await? {
            return Ok(candidate);
        }
    }
    unreachable!()
}

pub(super) async fn metadata(endpoint: &Endpoint, path: &str) -> CommandResult<(bool, u64)> {
    match endpoint {
        Endpoint::Local => {
            let meta = tokio::fs::metadata(path)
                .await
                .map_err(|error| fs_err(OP, "metadata", error))?;
            Ok((meta.is_dir(), meta.len()))
        }
        Endpoint::Remote { sftp, .. } => {
            let meta = sftp
                .metadata(path)
                .await
                .map_err(|error| fs_err(OP, "remote_metadata", error))?;
            Ok((meta.is_dir(), meta.size.unwrap_or(0)))
        }
    }
}

pub(super) async fn scan_source(
    endpoint: &Endpoint,
    root: &str,
) -> CommandResult<Vec<TransferItem>> {
    let (root_is_dir, root_size) = metadata(endpoint, root).await?;
    if !root_is_dir {
        return Ok(vec![TransferItem {
            source: root.to_string(),
            relative_segments: Vec::new(),
            is_dir: false,
            size: root_size,
        }]);
    }

    let mut items = Vec::new();
    let mut pending = vec![(root.to_string(), Vec::<String>::new())];
    while let Some((directory, relative)) = pending.pop() {
        match endpoint {
            Endpoint::Local => {
                let mut entries = tokio::fs::read_dir(&directory)
                    .await
                    .map_err(|error| fs_err(OP, "read_dir", error))?;
                while let Some(entry) = entries
                    .next_entry()
                    .await
                    .map_err(|error| fs_err(OP, "read_dir_entry", error))?
                {
                    let name = entry.file_name().to_string_lossy().to_string();
                    let mut child_relative = relative.clone();
                    child_relative.push(name);
                    let child = entry.path().to_string_lossy().to_string();
                    let file_type = entry
                        .file_type()
                        .await
                        .map_err(|error| fs_err(OP, "entry_type", error))?;
                    let is_dir = file_type.is_dir();
                    let size = if is_dir {
                        0
                    } else {
                        entry
                            .metadata()
                            .await
                            .map_err(|error| fs_err(OP, "entry_metadata", error))?
                            .len()
                    };
                    items.push(TransferItem {
                        source: child.clone(),
                        relative_segments: child_relative.clone(),
                        is_dir,
                        size,
                    });
                    if is_dir {
                        pending.push((child, child_relative));
                    }
                }
            }
            Endpoint::Remote { sftp, .. } => {
                let entries = sftp
                    .read_dir(&directory)
                    .await
                    .map_err(|error| fs_err(OP, "remote_read_dir", error))?;
                for entry in entries {
                    let name = entry.file_name();
                    let child = join_remote(&directory, &name);
                    let mut child_relative = relative.clone();
                    child_relative.push(name);
                    let is_dir = entry.metadata().is_dir();
                    items.push(TransferItem {
                        source: child.clone(),
                        relative_segments: child_relative.clone(),
                        is_dir,
                        size: if is_dir {
                            0
                        } else {
                            entry.metadata().size.unwrap_or(0)
                        },
                    });
                    if is_dir {
                        pending.push((child, child_relative));
                    }
                }
            }
        }
    }
    items.sort_by_key(|item| (!item.is_dir, item.relative_segments.len()));
    Ok(items)
}

pub(super) async fn create_directory(endpoint: &Endpoint, path: &str) -> CommandResult<()> {
    match endpoint {
        Endpoint::Local => tokio::fs::create_dir_all(path)
            .await
            .map_err(|error| fs_err(OP, "create_dir", error)),
        Endpoint::Remote { sftp, .. } => {
            if !sftp
                .try_exists(path)
                .await
                .map_err(|error| fs_err(OP, "remote_dir_exists", error))?
            {
                sftp.create_dir(path)
                    .await
                    .map_err(|error| fs_err(OP, "remote_create_dir", error))?;
            }
            Ok(())
        }
    }
}

async fn copy_stream<R, W>(
    reader: &mut R,
    writer: &mut W,
    tracker: &mut ProgressTracker,
) -> CommandResult<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut buffer = vec![0u8; COPY_BUFFER_BYTES];
    loop {
        let count = reader
            .read(&mut buffer)
            .await
            .map_err(|error| fs_err(OP, "read", error))?;
        if count == 0 {
            break;
        }
        writer
            .write_all(&buffer[..count])
            .await
            .map_err(|error| fs_err(OP, "write", error))?;
        tracker.add_bytes(count as u64);
    }
    writer
        .shutdown()
        .await
        .map_err(|error| fs_err(OP, "close", error))
}

async fn close_remote_file(file: &mut russh_sftp::client::fs::File) -> CommandResult<()> {
    file.shutdown()
        .await
        .map_err(|error| fs_err(OP, "close_remote", error))
}

pub(super) async fn copy_file(
    source_endpoint: &Endpoint,
    source: &str,
    destination_endpoint: &Endpoint,
    destination: &str,
    tracker: &mut ProgressTracker,
) -> CommandResult<()> {
    match (source_endpoint, destination_endpoint) {
        (Endpoint::Local, Endpoint::Local) => {
            let mut reader = tokio::fs::File::open(source)
                .await
                .map_err(|error| fs_err(OP, "open_source", error))?;
            let mut writer = tokio::fs::File::create(destination)
                .await
                .map_err(|error| fs_err(OP, "create_destination", error))?;
            copy_stream(&mut reader, &mut writer, tracker).await
        }
        (Endpoint::Local, Endpoint::Remote { sftp, .. }) => {
            let mut reader = tokio::fs::File::open(source)
                .await
                .map_err(|error| fs_err(OP, "open_source", error))?;
            let mut writer = sftp
                .open_with_flags(
                    destination,
                    OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
                )
                .await
                .map_err(|error| fs_err(OP, "open_remote_destination", error))?;
            copy_stream(&mut reader, &mut writer, tracker).await
        }
        (Endpoint::Remote { sftp, .. }, Endpoint::Local) => {
            let mut reader = sftp
                .open(source)
                .await
                .map_err(|error| fs_err(OP, "open_remote_source", error))?;
            let mut writer = tokio::fs::File::create(destination)
                .await
                .map_err(|error| fs_err(OP, "create_destination", error))?;
            copy_stream(&mut reader, &mut writer, tracker).await?;
            close_remote_file(&mut reader).await
        }
        (
            Endpoint::Remote {
                sftp: source_sftp, ..
            },
            Endpoint::Remote {
                sftp: destination_sftp,
                ..
            },
        ) => {
            let mut reader = source_sftp
                .open(source)
                .await
                .map_err(|error| fs_err(OP, "open_remote_source", error))?;
            let mut writer = destination_sftp
                .open_with_flags(
                    destination,
                    OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
                )
                .await
                .map_err(|error| fs_err(OP, "open_remote_destination", error))?;
            copy_stream(&mut reader, &mut writer, tracker).await?;
            close_remote_file(&mut reader).await
        }
    }
}

pub(super) fn path_is_within(candidate: &str, parent: &str) -> bool {
    let normalize = |value: &str| value.trim_end_matches(['/', '\\']).replace('\\', "/");
    let candidate = normalize(candidate);
    let parent = normalize(parent);
    candidate == parent || candidate.starts_with(&format!("{parent}/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_destination_inside_source_across_path_styles() {
        assert!(path_is_within("C:\\repo\\src", "C:\\repo"));
        assert!(path_is_within("/srv/repo/src", "/srv/repo/"));
        assert!(!path_is_within("C:\\repo-two", "C:\\repo"));
    }

    #[test]
    fn splits_extensions_without_breaking_dotfiles() {
        assert_eq!(split_name("a.txt"), ("a".into(), ".txt".into()));
        assert_eq!(split_name(".env"), (".env".into(), String::new()));
    }

    #[tokio::test]
    async fn scans_nested_local_directory_and_sums_file_sizes() {
        let root = tempfile::tempdir().unwrap();
        let nested = root.path().join("nested");
        tokio::fs::create_dir(&nested).await.unwrap();
        tokio::fs::write(root.path().join("a.txt"), b"abc")
            .await
            .unwrap();
        tokio::fs::write(nested.join("b.bin"), b"12345")
            .await
            .unwrap();

        let items = scan_source(&Endpoint::Local, root.path().to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(items.iter().filter(|item| !item.is_dir).count(), 2);
        assert_eq!(items.iter().map(|item| item.size).sum::<u64>(), 8);
        assert!(items
            .iter()
            .any(|item| item.relative_segments == ["nested", "b.bin"]));
    }

    #[test]
    fn inbound_local_source_accepts_existing_file_outside_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drop.bin");
        std::fs::write(&file, b"abc").unwrap();
        let resolved = inbound_local_source(&file).expect("existing file must resolve");
        assert_eq!(
            resolved
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .as_deref(),
            Some("drop.bin")
        );
    }

    #[test]
    fn inbound_local_source_rejects_missing_path() {
        assert!(inbound_local_source(Path::new("/definitely/missing/stabledge-drop")).is_none());
    }
}
