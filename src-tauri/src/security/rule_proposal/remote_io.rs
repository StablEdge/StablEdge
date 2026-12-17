use super::constants::{ERROR_APPLY_FAILED, ERROR_SCOPE_INVALID, FORMAL_FILE_NAMES};
use super::io;
use crate::remote::{exec, sftp};
// 规则文件落盘后远端索引缓存必须立即失效，否则 TTL 内索引仍是旧规则。
use crate::security::server::routes::project_instructions::remote_index_cache::invalidate_remote_index;
use russh_sftp::client::SftpSession;

pub async fn validated_target(
    sftp_session: &SftpSession,
    root: &str,
    relative_target: &str,
) -> Result<String, String> {
    let normalized = relative_target.replace('\\', "/");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(':')
        || normalized
            .split('/')
            .any(|segment| segment.is_empty() || matches!(segment, "." | ".."))
    {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target must be a normalized relative path"
        ));
    }
    let segments = normalized.split('/').collect::<Vec<_>>();
    if !segments
        .last()
        .is_some_and(|name| FORMAL_FILE_NAMES.contains(name))
    {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target filename must be AGENTS.md or AGENTS.override.md"
        ));
    }
    if segments
        .iter()
        .any(|segment| matches!(*segment, ".git" | ".stabledge"))
    {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: target is inside a protected directory"
        ));
    }

    let trimmed_root = root.trim_end_matches('/');
    let root = if trimmed_root.is_empty() {
        "/"
    } else {
        trimmed_root
    };
    let root_meta = sftp::symlink_stat(sftp_session, root)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote root lstat: {error}"))?;
    if root_meta.is_symlink || !root_meta.is_dir {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: remote root must be a regular directory"
        ));
    }
    let mut parent = root.to_string();
    for segment in &segments[..segments.len() - 1] {
        parent = sftp::join_remote(&parent, segment);
        let meta = sftp::symlink_stat(sftp_session, &parent)
            .await
            .map_err(|error| {
                format!("{ERROR_SCOPE_INVALID}: remote target parent must already exist: {error}")
            })?;
        if meta.is_symlink || !meta.is_dir {
            return Err(format!(
                "{ERROR_SCOPE_INVALID}: remote target ancestor must be a regular directory"
            ));
        }
    }
    let target = sftp::join_remote(root, &normalized);
    if sftp::exists(sftp_session, &target)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote target exists: {error}"))?
    {
        let meta = sftp::symlink_stat(sftp_session, &target)
            .await
            .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote target lstat: {error}"))?;
        if meta.is_symlink || !meta.is_file {
            return Err(format!(
                "{ERROR_SCOPE_INVALID}: remote project instruction target must be a regular file"
            ));
        }
    }
    Ok(target)
}

pub async fn read_target(
    sftp_session: &SftpSession,
    target: &str,
) -> Result<(bool, String), String> {
    if !sftp::exists(sftp_session, target)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote target exists: {error}"))?
    {
        return Ok((false, String::new()));
    }
    let bytes = sftp::read_bytes(sftp_session, target)
        .await
        .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote target read: {error}"))?;
    String::from_utf8(bytes)
        .map(|content| (true, content))
        .map_err(|_| format!("{ERROR_SCOPE_INVALID}: remote project instruction must be UTF-8"))
}

pub async fn current_matches(
    sftp_session: &SftpSession,
    target: &str,
    expected_exists: bool,
    expected_hash: &str,
) -> Result<bool, String> {
    let (exists, content) = read_target(sftp_session, target).await?;
    Ok(exists == expected_exists && io::content_hash(content.as_bytes()) == expected_hash)
}

pub async fn atomic_write(
    session: &crate::remote::connection::RemoteSession,
    sftp_session: &SftpSession,
    target: &str,
    content: &str,
) -> Result<(), String> {
    let parent = target
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .ok_or_else(|| format!("{ERROR_APPLY_FAILED}: remote target has no parent"))?;
    let temporary = sftp::join_remote(
        parent,
        &format!(".stabledge-rule-proposal-{}.tmp", uuid::Uuid::new_v4()),
    );
    sftp::write_bytes(sftp_session, &temporary, content.as_bytes())
        .await
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: remote stage write: {error}"))?;
    let command = format!(
        "mv -f -- {} {}",
        exec::quote_posix(&temporary),
        exec::quote_posix(target)
    );
    let output = exec::run(session, &command)
        .await
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: remote publish: {error}"))?;
    if output.exit_code != 0 {
        let _ = sftp::delete(sftp_session, &temporary).await;
        return Err(format!(
            "{ERROR_APPLY_FAILED}: remote atomic publish failed with exit {}",
            output.exit_code
        ));
    }
    invalidate_remote_index(&session.profile_id, target);
    Ok(())
}

pub async fn restore(
    session: &crate::remote::connection::RemoteSession,
    sftp_session: &SftpSession,
    target: &str,
    tracked: bool,
    before_exists: bool,
    content: &str,
) -> Result<(), String> {
    if tracked || before_exists {
        atomic_write(session, sftp_session, target, content).await
    } else if sftp::exists(sftp_session, target)
        .await
        .map_err(|error| format!("{ERROR_APPLY_FAILED}: remote restore exists: {error}"))?
    {
        sftp::delete(sftp_session, target)
            .await
            .map_err(|error| format!("{ERROR_APPLY_FAILED}: remote restore delete: {error}"))?;
        invalidate_remote_index(&session.profile_id, target);
        Ok(())
    } else {
        Ok(())
    }
}
