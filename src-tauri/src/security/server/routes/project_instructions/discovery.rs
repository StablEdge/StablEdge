use super::super::super::SecurityState;
use super::contracts::{
    directory_candidates, instruction_entry, relative_rule_path, response, scope_root,
    scope_segments, ProjectInstructionEntry, ProjectInstructionsResponse, ProjectMemberRoot,
    ERROR_FILE_TOO_LARGE, ERROR_TARGET_INVALID, MAX_BYTES,
};
use crate::remote::sftp;
use crate::security::error::SecurityError;
use crate::security::rule_proposal::constants::LEGACY_RULE_DIR;
use crate::security::rule_proposal::listing::{local_names_async, remote_names};
use std::path::Path;

/// 成员根下旧版 `.stabledge/` 的目录项；其它层或目录不存在时为空，符号链接拒绝。
async fn local_legacy_names(directory: &Path, depth: usize) -> Result<Vec<String>, SecurityError> {
    if depth != 0 {
        return Ok(Vec::new());
    }
    let legacy = directory.join(LEGACY_RULE_DIR);
    match tokio::fs::symlink_metadata(&legacy).await {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            Err(SecurityError::PathTraversal(LEGACY_RULE_DIR.to_string()))
        }
        Ok(metadata) if metadata.is_dir() => Ok(local_names_async(&legacy).await?),
        Ok(_) => Ok(Vec::new()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(SecurityError::Io(error)),
    }
}

pub(super) async fn discover_local_directory(
    canonical_root: &Path,
    directory: &Path,
    relative_scope: &[String],
    depth: usize,
) -> Result<Option<ProjectInstructionEntry>, SecurityError> {
    let names = local_names_async(directory).await?;
    let legacy_names = local_legacy_names(directory, depth).await?;
    for candidate in directory_candidates(&names, &legacy_names) {
        let path = directory.join(&candidate.path);
        let metadata = match tokio::fs::symlink_metadata(&path).await {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(SecurityError::Io(error)),
        };
        let relative = relative_rule_path(relative_scope, &candidate.path);
        if metadata.file_type().is_symlink() {
            return Err(SecurityError::PathTraversal(relative));
        }
        if !metadata.is_file() {
            continue;
        }
        if metadata.len() as usize > MAX_BYTES {
            return Err(SecurityError::Validation(format!(
                "{ERROR_FILE_TOO_LARGE}: {relative} exceeds {MAX_BYTES} bytes"
            )));
        }
        let canonical_path = tokio::fs::canonicalize(&path).await?;
        if !canonical_path.starts_with(canonical_root) {
            return Err(SecurityError::PathTraversal(relative));
        }
        let bytes = tokio::fs::read(canonical_path).await?;
        if bytes.is_empty() {
            continue;
        }
        return instruction_entry(
            candidate,
            relative,
            scope_root(relative_scope),
            depth,
            bytes,
        )
        .map(Some);
    }
    Ok(None)
}

/// 调用方的目录提示只对尚不存在的目标有意义；已存在的目标以磁盘上的真实类型为准。
/// 否则对单个文件做 search 时文件会被当成作用域目录，在祖先校验里被判为非法目标，
/// 而对目录传文件提示又会漏掉该目录自身的规则。符号链接保持提示，交给逐级校验拒绝。
async fn local_target_is_directory(root: &Path, target_segments: &[String], hint: bool) -> bool {
    let target = target_segments
        .iter()
        .fold(root.to_path_buf(), |path, segment| path.join(segment));
    match tokio::fs::symlink_metadata(&target).await {
        Ok(metadata) if metadata.is_dir() => true,
        Ok(metadata) if metadata.is_file() => false,
        _ => hint,
    }
}

pub(super) async fn discover_local(
    member: &ProjectMemberRoot,
    root: &Path,
    target_path: String,
    target_segments: &[String],
    target_is_directory: bool,
) -> Result<ProjectInstructionsResponse, SecurityError> {
    let canonical_root = tokio::fs::canonicalize(root).await?;
    let root_metadata = tokio::fs::symlink_metadata(root).await?;
    if root_metadata.file_type().is_symlink() || !root_metadata.is_dir() {
        return Err(SecurityError::PathTraversal(
            "workspace root is not a regular directory".to_string(),
        ));
    }
    let mut entries = Vec::new();
    let mut directory = canonical_root.clone();
    let target_is_directory =
        local_target_is_directory(&canonical_root, target_segments, target_is_directory).await;
    let scope = scope_segments(target_segments, target_is_directory);
    for depth in 0..=scope.len() {
        let relative_scope = &scope[..depth];
        if depth > 0 {
            directory.push(&scope[depth - 1]);
        }
        let metadata = match tokio::fs::symlink_metadata(&directory).await {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(SecurityError::Io(error)),
        };
        if metadata.file_type().is_symlink() {
            return Err(SecurityError::PathTraversal(scope_root(relative_scope)));
        }
        if !metadata.is_dir() {
            return Err(SecurityError::Validation(format!(
                "{ERROR_TARGET_INVALID}: target ancestor is not a directory"
            )));
        }
        let canonical_directory = tokio::fs::canonicalize(&directory).await?;
        if !canonical_directory.starts_with(&canonical_root) {
            return Err(SecurityError::PathTraversal(scope_root(relative_scope)));
        }
        if let Some(entry) =
            discover_local_directory(&canonical_root, &canonical_directory, relative_scope, depth)
                .await?
        {
            entries.push(entry);
        }
    }
    response(member, target_path, entries)
}

pub(super) fn remote_error(op: &str, error: crate::remote::RemoteError) -> SecurityError {
    SecurityError::SandboxExecution(format!("{op}: {} ({})", error.message, error.code))
}

async fn remote_rule_names(
    session: &russh_sftp::client::SftpSession,
    directory: &str,
) -> Result<Vec<String>, SecurityError> {
    remote_names(session, directory)
        .await
        .map_err(|error| remote_error("project instructions list", error))
}

async fn remote_legacy_names(
    session: &russh_sftp::client::SftpSession,
    directory: &str,
    depth: usize,
) -> Result<Vec<String>, SecurityError> {
    if depth != 0 {
        return Ok(Vec::new());
    }
    let legacy = sftp::join_remote(directory, LEGACY_RULE_DIR);
    if !sftp::exists(session, &legacy)
        .await
        .map_err(|error| remote_error("project instructions parent exists", error))?
    {
        return Ok(Vec::new());
    }
    let metadata = sftp::symlink_stat(session, &legacy)
        .await
        .map_err(|error| remote_error("project instructions parent lstat", error))?;
    if metadata.is_symlink {
        return Err(SecurityError::PathTraversal(LEGACY_RULE_DIR.to_string()));
    }
    if !metadata.is_dir {
        return Ok(Vec::new());
    }
    remote_rule_names(session, &legacy).await
}

pub(super) async fn discover_remote_directory(
    session: &russh_sftp::client::SftpSession,
    directory: &str,
    relative_scope: &[String],
    depth: usize,
) -> Result<Option<ProjectInstructionEntry>, SecurityError> {
    let names = remote_rule_names(session, directory).await?;
    let legacy_names = remote_legacy_names(session, directory, depth).await?;
    for candidate in directory_candidates(&names, &legacy_names) {
        let path = sftp::join_remote(directory, &candidate.path);
        let exists = sftp::exists(session, &path)
            .await
            .map_err(|error| remote_error("project instructions exists", error))?;
        if !exists {
            continue;
        }
        let metadata = sftp::symlink_stat(session, &path)
            .await
            .map_err(|error| remote_error("project instructions lstat", error))?;
        let relative = relative_rule_path(relative_scope, &candidate.path);
        if metadata.is_symlink {
            return Err(SecurityError::PathTraversal(relative));
        }
        if !metadata.is_file {
            continue;
        }
        if metadata.size as usize > MAX_BYTES {
            return Err(SecurityError::Validation(format!(
                "{ERROR_FILE_TOO_LARGE}: {relative} exceeds {MAX_BYTES} bytes"
            )));
        }
        let bytes = sftp::read_bytes(session, &path)
            .await
            .map_err(|error| remote_error("project instructions read", error))?;
        if bytes.is_empty() {
            continue;
        }
        return instruction_entry(
            candidate,
            relative,
            scope_root(relative_scope),
            depth,
            bytes,
        )
        .map(Some);
    }
    Ok(None)
}

/// 远端版本的 [`local_target_is_directory`]：已存在的目标按真实类型确定作用域。
async fn remote_target_is_directory(
    session: &russh_sftp::client::SftpSession,
    root: &str,
    target_segments: &[String],
    hint: bool,
) -> Result<bool, SecurityError> {
    let target = target_segments
        .iter()
        .fold(root.to_string(), |path, segment| {
            sftp::join_remote(&path, segment)
        });
    let exists = sftp::exists(session, &target)
        .await
        .map_err(|error| remote_error("project instructions target exists", error))?;
    if !exists {
        return Ok(hint);
    }
    let metadata = sftp::symlink_stat(session, &target)
        .await
        .map_err(|error| remote_error("project instructions target lstat", error))?;
    let is_directory = match (metadata.is_symlink, metadata.is_dir, metadata.is_file) {
        (false, true, _) => true,
        (false, _, true) => false,
        _ => hint,
    };
    Ok(is_directory)
}

pub(super) async fn discover_remote(
    state: &SecurityState,
    member: &ProjectMemberRoot,
    profile_id: &str,
    root: &str,
    target_path: String,
    target_segments: &[String],
    target_is_directory: bool,
) -> Result<ProjectInstructionsResponse, SecurityError> {
    let session = state
        .remote
        .sftp(profile_id)
        .await
        .map_err(|error| remote_error("project instructions sftp", error))?;
    let mut entries = Vec::new();
    let trimmed_root = root.trim_end_matches('/');
    let mut directory = if trimmed_root.is_empty() {
        "/".to_string()
    } else {
        trimmed_root.to_string()
    };
    let target_is_directory =
        remote_target_is_directory(&session, &directory, target_segments, target_is_directory)
            .await?;
    let scope = scope_segments(target_segments, target_is_directory);
    for depth in 0..=scope.len() {
        let relative_scope = &scope[..depth];
        if depth > 0 {
            directory = sftp::join_remote(&directory, &scope[depth - 1]);
        }
        let exists = sftp::exists(&session, &directory)
            .await
            .map_err(|error| remote_error("project instructions directory exists", error))?;
        if !exists {
            break;
        }
        let metadata = sftp::symlink_stat(&session, &directory)
            .await
            .map_err(|error| remote_error("project instructions directory lstat", error))?;
        if metadata.is_symlink {
            return Err(SecurityError::PathTraversal(scope_root(relative_scope)));
        }
        if !metadata.is_dir {
            return Err(SecurityError::Validation(format!(
                "{ERROR_TARGET_INVALID}: remote target ancestor is not a directory"
            )));
        }
        if let Some(entry) =
            discover_remote_directory(&session, &directory, relative_scope, depth).await?
        {
            entries.push(entry);
        }
    }
    response(member, target_path, entries)
}
