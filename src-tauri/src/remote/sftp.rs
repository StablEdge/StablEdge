//! 与 `fs_local` 对等的 SFTP 文件操作（`fs_*` 命令按 workspace.kind 分流至此）。
//!
//! 全部函数接收已建立的 [`SftpSession`]（由 `ConnectionManager::sftp` 提供），
//! 返回 remote 域错误；命令层负责映射到 `SerializableError`。读入内存的
//! 操作受 [`SFTP_READ_MAX_BYTES`] 上限约束。

use super::codes;
use super::constants::{
    HIDDEN_LOCK_FILE_PREFIX as LOCK_PREFIX, HIDDEN_VCS_DIR, REMOTE_DIR_ENTRIES_MAX,
    SFTP_READ_MAX_BYTES,
};
use super::error::RemoteError;
use crate::storage::db::constants::SYSTEM_HIDDEN_ENTRIES;
use russh_sftp::client::SftpSession;

pub use super::sftp_head::read_head;

/// 远端文件元信息（与 `fs_stat` 的 `FileMeta` wire 形状对等）。
#[derive(Debug, Clone)]
pub struct RemoteFileMeta {
    pub size: u64,
    pub is_file: bool,
    pub is_dir: bool,
    pub is_symlink: bool,
    /// 最后修改时间（Unix 毫秒；SFTP 只有秒级精度）。
    pub modified_ms: Option<u64>,
}

/// 远端目录项（与 `fs_list_dir` 的 `DirEntry` wire 形状对等）。
#[derive(Debug, Clone)]
pub struct RemoteDirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

pub(super) fn op_err(op: &str, e: impl std::fmt::Display) -> RemoteError {
    // SFTP 请求失败可能是连接死亡（瞬时），也可能是权限 / 不存在等永久失败；
    // 无法区分时按不可重试报告，连接级失败由 ConnectionManager 的 invalidate 兜底。
    // russh-sftp 客户端 handle 计数触顶是瞬时的：关 handle / 重建子系统后可恢复。
    let message = format!("{op}: {e}");
    if is_handle_limit_message(&message) {
        RemoteError::transient(codes::SFTP_OP_FAILED, message)
    } else {
        RemoteError::new(codes::SFTP_OP_FAILED, message)
    }
}

fn is_handle_limit_message(message: &str) -> bool {
    message.to_ascii_lowercase().contains("handle limit")
}

/// russh-sftp 客户端 handle 计数触顶（`Limit exceeded: Handle limit reached`）。
pub(crate) fn is_handle_limit(err: &RemoteError) -> bool {
    is_handle_limit_message(&err.message)
}

/// 远端路径拼接（SFTP 统一 `/` 分隔，不引入本地 `Path` 语义）。
pub fn join_remote(parent: &str, name: &str) -> String {
    if parent.ends_with('/') {
        format!("{parent}{name}")
    } else {
        format!("{parent}/{name}")
    }
}

/// 远端路径的文件名段。
pub fn remote_file_name(path: &str) -> Option<&str> {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
}

pub(crate) fn is_hidden_system_entry(name: &str) -> bool {
    SYSTEM_HIDDEN_ENTRIES.contains(&name) || name == HIDDEN_VCS_DIR || name.starts_with(LOCK_PREFIX)
}

/// stat：远端文件 size / is_file。
pub async fn stat(sftp: &SftpSession, path: &str) -> Result<RemoteFileMeta, RemoteError> {
    let meta = sftp.metadata(path).await.map_err(|e| op_err("stat", e))?;
    Ok(RemoteFileMeta {
        size: meta.size.unwrap_or(0),
        is_file: meta.is_regular(),
        is_dir: meta.is_dir(),
        is_symlink: meta.is_symlink(),
        modified_ms: meta.mtime.map(|secs| u64::from(secs) * 1000),
    })
}

/// lstat：不跟随符号链接，用于可信路径逐级校验。
pub async fn symlink_stat(sftp: &SftpSession, path: &str) -> Result<RemoteFileMeta, RemoteError> {
    let meta = sftp
        .symlink_metadata(path)
        .await
        .map_err(|e| op_err("lstat", e))?;
    Ok(RemoteFileMeta {
        size: meta.size.unwrap_or(0),
        is_file: meta.is_regular(),
        is_dir: meta.is_dir(),
        is_symlink: meta.is_symlink(),
        modified_ms: meta.mtime.map(|secs| u64::from(secs) * 1000),
    })
}

/// 列出远端目录直接子项（目录优先、名称不区分大小写升序；过滤系统屏蔽项；
/// 条目数受 [`REMOTE_DIR_ENTRIES_MAX`] 上限保护）。
pub async fn list_dir(sftp: &SftpSession, path: &str) -> Result<Vec<RemoteDirEntry>, RemoteError> {
    let read_dir = sftp
        .read_dir(path)
        .await
        .map_err(|e| op_err("list_dir", e))?;
    let mut entries: Vec<RemoteDirEntry> = Vec::new();
    for entry in read_dir {
        let name = entry.file_name();
        if is_hidden_system_entry(&name) {
            continue;
        }
        let is_dir = entry.metadata().is_dir();
        entries.push(RemoteDirEntry {
            path: join_remote(path, &name),
            name,
            is_dir,
        });
        if entries.len() >= REMOTE_DIR_ENTRIES_MAX {
            break;
        }
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

/// 读整个远端文件进内存；超过 [`SFTP_READ_MAX_BYTES`] 返回结构化错误。
pub async fn read_bytes(sftp: &SftpSession, path: &str) -> Result<Vec<u8>, RemoteError> {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    let meta = sftp
        .metadata(path)
        .await
        .map_err(|e| op_err("read.stat", e))?;
    let size = meta.size.unwrap_or(0) as usize;
    if size > SFTP_READ_MAX_BYTES {
        return Err(RemoteError::new(
            codes::SFTP_OP_FAILED,
            format!("read: file too large ({size} bytes, max {SFTP_READ_MAX_BYTES})"),
        ));
    }
    // 不用 `SftpSession::read`：它读完后靠 File Drop 的 `close_nowait`，
    // russh-sftp 客户端 handle 计数器不会回退，几次读就会 `Handle limit reached`。
    let mut file = sftp.open(path).await.map_err(|e| op_err("read.open", e))?;
    let mut buf = Vec::with_capacity(size);
    let read_result = file.read_to_end(&mut buf).await;
    let close_result = file.shutdown().await;
    read_result.map_err(|e| op_err("read", e))?;
    close_result.map_err(|e| op_err("read.close", e))?;
    Ok(buf)
}

/// 覆盖写入远端文件（不存在则创建）。
///
/// 不能用 `SftpSession::write`：它只带 `WRITE` 标志打开——目标不存在时报
/// `No such file`（远程项目注册首次写 `.sd` 标记必踩），且缺 `TRUNCATE`，
/// 覆盖写更短内容会残留旧尾部。这里显式 `CREATE | TRUNCATE | WRITE`。
pub async fn write_bytes(sftp: &SftpSession, path: &str, data: &[u8]) -> Result<(), RemoteError> {
    use russh_sftp::protocol::OpenFlags;
    use tokio::io::AsyncWriteExt as _;

    let mut file = sftp
        .open_with_flags(
            path,
            OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
        )
        .await
        .map_err(|e| op_err("write.open", e))?;
    file.write_all(data).await.map_err(|e| op_err("write", e))?;
    // 显式 close（shutdown → SSH_FXP_CLOSE），不依赖 drop 的异步收尾。
    file.shutdown()
        .await
        .map_err(|e| op_err("write.close", e))?;
    Ok(())
}

/// 新建空文件；已存在报错（与 `fs_create_file` 语义对齐，不覆盖）。
pub async fn create_file(sftp: &SftpSession, path: &str) -> Result<(), RemoteError> {
    use tokio::io::AsyncWriteExt as _;

    if exists(sftp, path).await? {
        return Err(op_err("create_file", format!("already exists: {path}")));
    }
    // `SftpSession::create` 返回的 File 必须显式 shutdown，否则走 close_nowait 泄漏 handle。
    let mut file = sftp
        .create(path)
        .await
        .map_err(|e| op_err("create_file", e))?;
    file.shutdown()
        .await
        .map_err(|e| op_err("create_file.close", e))?;
    Ok(())
}

/// 新建目录；已存在报错。
pub async fn create_dir(sftp: &SftpSession, path: &str) -> Result<(), RemoteError> {
    sftp.create_dir(path)
        .await
        .map_err(|e| op_err("create_dir", e))
}

/// 重命名 / 移动；目标已存在报错（与 `fs_rename` 语义对齐，避免静默覆盖）。
pub async fn rename(sftp: &SftpSession, from: &str, to: &str) -> Result<(), RemoteError> {
    if exists(sftp, to).await? {
        return Err(op_err("rename", format!("target already exists: {to}")));
    }
    sftp.rename(from, to).await.map_err(|e| op_err("rename", e))
}

/// 删除文件或目录（目录递归）。
pub async fn delete(sftp: &SftpSession, path: &str) -> Result<(), RemoteError> {
    let meta = sftp
        .metadata(path)
        .await
        .map_err(|e| op_err("delete.stat", e))?;
    if meta.is_dir() {
        delete_dir_recursive(sftp, path).await
    } else {
        sftp.remove_file(path)
            .await
            .map_err(|e| op_err("delete", e))
    }
}

/// 目录递归删除。SFTP 无原生递归删除，逐层 DFS；用显式栈避免 async 递归。
async fn delete_dir_recursive(sftp: &SftpSession, root: &str) -> Result<(), RemoteError> {
    let mut stack: Vec<String> = vec![root.to_string()];
    // 后序删除：先收集全部目录，文件即遇即删。
    let mut dirs: Vec<String> = Vec::new();
    while let Some(dir) = stack.pop() {
        let read_dir = sftp
            .read_dir(&dir)
            .await
            .map_err(|e| op_err("delete.read_dir", e))?;
        for entry in read_dir {
            let child = join_remote(&dir, &entry.file_name());
            if entry.metadata().is_dir() {
                stack.push(child);
            } else {
                sftp.remove_file(&child)
                    .await
                    .map_err(|e| op_err("delete.file", e))?;
            }
        }
        dirs.push(dir);
    }
    // 深路径在后（后进 stack 先弹出），逆序即自底向上。
    for dir in dirs.iter().rev() {
        sftp.remove_dir(dir)
            .await
            .map_err(|e| op_err("delete.dir", e))?;
    }
    Ok(())
}

/// 路径是否存在。
pub async fn exists(sftp: &SftpSession, path: &str) -> Result<bool, RemoteError> {
    sftp.try_exists(path).await.map_err(|e| op_err("exists", e))
}

/// 把远端文件 / 目录复制进远端目标目录；名称冲突时追加 `(n)` 去重，
/// 返回最终远端路径（与 `fs_copy_path` 语义对齐）。目录复制经内存逐文件搬运。
pub async fn copy_into(
    sftp: &SftpSession,
    src: &str,
    dest_dir: &str,
) -> Result<String, RemoteError> {
    let name =
        remote_file_name(src).ok_or_else(|| op_err("copy", format!("no file name in: {src}")))?;
    let dest = unique_dest(sftp, dest_dir, name).await?;
    let meta = sftp
        .metadata(src)
        .await
        .map_err(|e| op_err("copy.stat", e))?;
    if meta.is_dir() {
        copy_dir_recursive(sftp, src, &dest).await?;
    } else {
        let data = read_bytes(sftp, src).await?;
        write_bytes(sftp, &dest, &data).await?;
    }
    Ok(dest)
}

async fn unique_dest(sftp: &SftpSession, dir: &str, name: &str) -> Result<String, RemoteError> {
    let candidate = join_remote(dir, name);
    if !exists(sftp, &candidate).await? {
        return Ok(candidate);
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.to_string(), String::new()),
    };
    let mut n = 1u32;
    loop {
        let candidate = join_remote(dir, &format!("{stem} ({n}){ext}"));
        if !exists(sftp, &candidate).await? {
            return Ok(candidate);
        }
        n += 1;
    }
}

/// 目录递归复制（BFS，显式队列避免 async 递归）。
async fn copy_dir_recursive(sftp: &SftpSession, src: &str, dst: &str) -> Result<(), RemoteError> {
    let mut queue: Vec<(String, String)> = vec![(src.to_string(), dst.to_string())];
    while let Some((from, to)) = queue.pop() {
        if !exists(sftp, &to).await? {
            sftp.create_dir(&to)
                .await
                .map_err(|e| op_err("copy.mkdir", e))?;
        }
        let read_dir = sftp
            .read_dir(&from)
            .await
            .map_err(|e| op_err("copy.read_dir", e))?;
        for entry in read_dir {
            let name = entry.file_name();
            let child_from = join_remote(&from, &name);
            let child_to = join_remote(&to, &name);
            if entry.metadata().is_dir() {
                queue.push((child_from, child_to));
            } else {
                let data = read_bytes(sftp, &child_from).await?;
                write_bytes(sftp, &child_to, &data).await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_remote_handles_trailing_slash() {
        assert_eq!(join_remote("/home/dev", "a.txt"), "/home/dev/a.txt");
        assert_eq!(join_remote("/home/dev/", "a.txt"), "/home/dev/a.txt");
        assert_eq!(join_remote("/", "a"), "/a");
    }

    #[test]
    fn remote_file_name_extracts_last_segment() {
        assert_eq!(remote_file_name("/home/dev/a.txt"), Some("a.txt"));
        assert_eq!(remote_file_name("/home/dev/"), Some("dev"));
        assert_eq!(remote_file_name("/"), None);
    }

    #[test]
    fn hidden_system_entries_are_filtered() {
        use crate::product::{PROJECT_DATA_DIR as DATA, WORKSPACE_MARKER_FILE as MARKER};
        for name in [MARKER, DATA, ".git", "~$doc.docx"] {
            assert!(is_hidden_system_entry(name), "{name}");
        }
        assert!(!is_hidden_system_entry(".env"));
        assert!(!is_hidden_system_entry("readme.md"));
    }

    #[test]
    fn handle_limit_message_is_detected() {
        assert!(is_handle_limit_message(
            "list_dir: Limit exceeded: Handle limit reached"
        ));
        assert!(is_handle_limit(&RemoteError::new(
            codes::SFTP_OP_FAILED,
            "list_dir: Limit exceeded: Handle limit reached",
        )));
        assert!(!is_handle_limit_message("list_dir: permission denied"));
    }
}
