//! `fs_*` 域：通用文件系统薄封装（本步两条）。
//!
//! `fs_*` 域的统一错误码 `FS_OP_FAILED` 仍由
//! [`crate::commands::media_download::codes`] 提供，本模块通过
//! [`super::types::fs_err`] 包装，遵循"字面量只定义一次"硬约束。
//!
//! `fs_*` 域 IPC（保留原对外路径与语义）：
//!
//! - [`fs_stat`]：读取文件 size / is_file 元信息。
//! - [`fs_read_image_thumbnail`]：读取图片小图的 base64 Data URL；非图
//!   片 / 读取失败 / 文件过大都返回空字符串，不抛错。
//! - [`fs_list_dir`]：列出目录的直接子项（目录优先、名称升序），供项目
//!   文件树懒加载逐层展开。
//! - [`fs_open_path`]：用系统默认程序打开文件 / 目录。
//! - [`fs_open_in_browser`]：用系统默认浏览器打开本地文件。
//! - [`fs_reveal_in_explorer`]：在系统文件管理器中定位并选中条目。
//! - [`fs_create_file`] / [`fs_create_dir`]：新建空文件 / 目录（已存在报错）。
//! - [`fs_rename`]：重命名 / 移动（目标已存在报错）。
//! - [`fs_delete`]：删除文件或目录（目录递归）。
//! - [`fs_copy_path`]：把文件 / 目录（递归）复制到目标目录，名称冲突时
//!   自动追加 `(n)` 去重，返回最终绝对路径。
//! - [`fs_copy_to_clipboard`]：把文件 / 目录写入系统剪贴板的文件列表格式，供
//!   资源管理器等外部应用直接粘贴。

use crate::commands::error::CommandResult;
use crate::remote::sftp as remote_sftp;
// 远端写操作不经规则提案通道，结束后须让规则索引缓存失效（幂等且廉价，成败都执行）。
use crate::security::server::routes::project_instructions::remote_index_cache::{
    invalidate_remote_index_after_fs_change as invalidate_rules_index, RemoteFsChange,
};
use crate::state::AppState;
use std::path::{Path, PathBuf};
use tauri::State;

use super::fs_dispatch::{local_only_error, remote_profile_for, sftp_for};
use super::fs_local_ops::{
    copy_into, copy_path_to_clipboard, create_file, delete_path, open_in_default_browser,
    read_clipboard_file_paths, read_dir_sorted, reveal_in_explorer,
};
use super::thumbnail::make_thumbnail_data_url;
use super::types::{fs_err, DirEntry, FileMeta, ThumbnailResult};

fn remote_err(e: crate::remote::RemoteError) -> crate::commands::error::SerializableError {
    e.into_serializable()
}

/// 读取文件的 size / is_file / 修改时间元信息。
#[tauri::command]
#[specta::specta]
pub async fn fs_stat(state: State<'_, AppState>, path: String) -> CommandResult<FileMeta> {
    const OP: &str = "fs_stat";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = sftp_for(&state, &profile_id).await?;
        let meta = remote_sftp::stat(&sftp, &path).await.map_err(remote_err)?;
        return Ok(FileMeta {
            size: meta.size,
            is_file: meta.is_file,
            modified_ms: meta.modified_ms,
        });
    }

    let meta = std::fs::metadata(&path).map_err(|e| fs_err(OP, "metadata", e))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok());
    Ok(FileMeta {
        size: meta.len(),
        is_file: meta.is_file(),
        modified_ms,
    })
}

/// 列出目录的直接子项（不递归），用于项目文件树逐层懒加载。
///
/// 排序：目录优先，其次按文件名不区分大小写升序。无法读取元信息的条目
/// 被跳过（best-effort，不因单个坏条目整体失败）。
///
/// **运行时纪律**：`read_dir_sorted` 是同步阻塞 I/O；agent 高频写盘期间
/// 前端会并发展开多个目录，若直接跑在 async 上下文会占满 Tokio worker、
/// 拖慢所有 IPC（文件树/编辑器表现为长时间 pending）。与
/// `storage/admin.rs` 同策，walk 扔到 blocking 线程池。
#[tauri::command]
#[specta::specta]
pub async fn fs_list_dir(state: State<'_, AppState>, path: String) -> CommandResult<Vec<DirEntry>> {
    const OP: &str = "fs_list_dir";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let entries = super::fs_dispatch::list_remote_dir(&state, &profile_id, &path).await?;
        return Ok(entries
            .into_iter()
            .map(|e| DirEntry {
                name: e.name,
                path: e.path,
                is_dir: e.is_dir,
            })
            .collect());
    }

    tokio::task::spawn_blocking(move || read_dir_sorted(&path))
        .await
        .map_err(|e| fs_err(OP, "join", e))?
        .map_err(|e| fs_err(OP, "read_dir", e))
}

/// 用系统默认程序打开文件 / 目录。
///
/// 路径不存在 → `VALIDATION_FAILED`；可执行文件 → `FS_OPEN_EXECUTABLE_BLOCKED`；
/// 系统调用失败 → `FS_OP_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn fs_open_path(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_open_path";

    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }

    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(crate::commands::error::SerializableError::validation(
            format!("{OP}.path: 路径不存在: {path}"),
        ));
    }
    crate::security::exec_guard::ensure_system_openable(OP, &p)?;
    crate::security::open_path(&p).map_err(|e| fs_err(OP, "open", e))
}

/// 用系统默认浏览器打开本地文件（HTML 预览用）。
///
/// 路径不存在 → `VALIDATION_FAILED`；启动失败 → `FS_OP_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn fs_open_in_browser(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_open_in_browser";

    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }

    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(crate::commands::error::SerializableError::validation(
            format!("{OP}.path: 文件不存在: {path}"),
        ));
    }
    open_in_default_browser(&p).map_err(|e| fs_err(OP, "spawn", e))
}

/// 在系统文件管理器中定位并选中条目（Windows `explorer /select`，macOS `open -R`）。
#[tauri::command]
#[specta::specta]
pub async fn fs_reveal_in_explorer(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_reveal_in_explorer";

    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }

    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(crate::commands::error::SerializableError::validation(
            format!("{OP}.path: 路径不存在: {path}"),
        ));
    }
    reveal_in_explorer(&p).map_err(|e| fs_err(OP, "reveal", e))
}

/// 新建空文件；若已存在则报错（不覆盖）。
#[tauri::command]
#[specta::specta]
pub async fn fs_create_file(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_create_file";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = sftp_for(&state, &profile_id).await?;
        let result = remote_sftp::create_file(&sftp, &path).await;
        invalidate_rules_index(&profile_id, &path, RemoteFsChange::FileWrite);
        return result.map_err(remote_err);
    }

    git_invalidated(&[path.as_str()], create_file(&path)).map_err(|e| fs_err(OP, "create", e))
}

/// 新建目录；若已存在则报错。父目录必须存在。
#[tauri::command]
#[specta::specta]
pub async fn fs_create_dir(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_create_dir";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = sftp_for(&state, &profile_id).await?;
        return remote_sftp::create_dir(&sftp, &path)
            .await
            .map_err(remote_err);
    }

    std::fs::create_dir(&path).map_err(|e| fs_err(OP, "create", e))
}

/// 重命名 / 移动；目标已存在则报错，避免静默覆盖。
#[tauri::command]
#[specta::specta]
pub async fn fs_rename(state: State<'_, AppState>, from: String, to: String) -> CommandResult<()> {
    const OP: &str = "fs_rename";

    if let Some(profile_id) = remote_profile_for(&state, &from).await {
        // 目标路径也必须在同一远程白名单内（禁止跨界移动）。
        if remote_profile_for(&state, &to).await.as_deref() != Some(profile_id.as_str()) {
            return Err(crate::commands::error::SerializableError::new(
                crate::remote::codes::SFTP_PATH_DENIED,
                format!("{OP}.to: target outside remote workspace: {to}"),
            ));
        }
        let sftp = sftp_for(&state, &profile_id).await?;
        let result = remote_sftp::rename(&sftp, &from, &to).await;
        invalidate_rules_index(&profile_id, &from, RemoteFsChange::TreeChange);
        invalidate_rules_index(&profile_id, &to, RemoteFsChange::TreeChange);
        return result.map_err(remote_err);
    }

    if Path::new(&to).exists() {
        return Err(crate::commands::error::SerializableError::validation(
            format!("{OP}.to: 目标已存在: {to}"),
        ));
    }
    git_invalidated(&[from.as_str(), to.as_str()], std::fs::rename(&from, &to))
        .map_err(|e| fs_err(OP, "rename", e))
}

/// 删除文件或目录（目录递归）。
#[tauri::command]
#[specta::specta]
pub async fn fs_delete(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_delete";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = sftp_for(&state, &profile_id).await?;
        let result = remote_sftp::delete(&sftp, &path).await;
        invalidate_rules_index(&profile_id, &path, RemoteFsChange::TreeChange);
        return result.map_err(remote_err);
    }

    git_invalidated(&[path.as_str()], delete_path(&path)).map_err(|e| fs_err(OP, "delete", e))
}

/// 本地写操作完成后（含失败，可能已部分生效）作废相关仓库的 git 状态缓存。
fn git_invalidated<T>(paths: &[&str], result: T) -> T {
    for path in paths {
        crate::git_status::status_cache::invalidate(Path::new(path));
    }
    result
}

/// 把文件 / 目录复制到目标目录；名称冲突时自动追加 `(n)` 去重，返回最终绝对路径。
#[tauri::command]
#[specta::specta]
pub async fn fs_copy_path(
    state: State<'_, AppState>,
    src: String,
    dest_dir: String,
) -> CommandResult<String> {
    const OP: &str = "fs_copy_path";

    if let Some(profile_id) = remote_profile_for(&state, &src).await {
        if remote_profile_for(&state, &dest_dir).await.as_deref() != Some(profile_id.as_str()) {
            return Err(crate::commands::error::SerializableError::new(
                crate::remote::codes::SFTP_PATH_DENIED,
                format!("{OP}.dest: target outside remote workspace: {dest_dir}"),
            ));
        }
        let sftp = sftp_for(&state, &profile_id).await?;
        let result = remote_sftp::copy_into(&sftp, &src, &dest_dir).await;
        invalidate_rules_index(&profile_id, &dest_dir, RemoteFsChange::TreeChange);
        return result.map_err(remote_err);
    }

    let final_path = git_invalidated(&[dest_dir.as_str()], copy_into(&src, &dest_dir))
        .map_err(|e| fs_err(OP, "copy", e))?;
    Ok(final_path.to_string_lossy().to_string())
}

/// 把文件 / 目录写入系统剪贴板的文件列表格式，而不是仅复制路径文本。
#[tauri::command]
#[specta::specta]
pub async fn fs_copy_to_clipboard(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "fs_copy_to_clipboard";

    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }

    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(crate::commands::error::SerializableError::validation(
            format!("{OP}.path: 路径不存在: {path}"),
        ));
    }
    copy_path_to_clipboard(&p).map_err(|e| fs_err(OP, "clipboard", e))
}

/// 读取系统剪贴板里的文件 / 文件夹列表（资源管理器里「复制」后的内容），
/// 供输入框粘贴时把它们作为附件；剪贴板里不是文件时返回空列表。
#[tauri::command]
#[specta::specta]
pub async fn fs_clipboard_file_paths() -> CommandResult<Vec<String>> {
    const OP: &str = "fs_clipboard_file_paths";
    let paths = crate::runtime::spawn_blocking(read_clipboard_file_paths)
        .await
        .map_err(|e| fs_err(OP, "join", e))?
        .map_err(|e| fs_err(OP, "clipboard", e))?;
    Ok(paths
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// 读取图片缩略图的 base64 Data URL；非图片 / 读取失败 / 文件过大（>10 MB）
/// 都返回空字符串 `thumbnail_data_url: ""`，**不**抛出错误（保持旧
/// `read_image_thumbnail` 的 best-effort 语义，前端已基于此写了 fallback）。
#[tauri::command]
#[specta::specta]
pub async fn fs_read_image_thumbnail(
    state: State<'_, AppState>,
    path: String,
) -> CommandResult<ThumbnailResult> {
    // 远程文件不做缩略图（best-effort 语义：返回空串，前端走 fallback）。
    if remote_profile_for(&state, &path).await.is_some() {
        return Ok(ThumbnailResult {
            thumbnail_data_url: String::new(),
        });
    }

    let p = PathBuf::from(&path);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let thumb = crate::runtime::spawn_blocking(move || make_thumbnail_data_url(&p, &name))
        .await
        .unwrap_or_default();
    Ok(ThumbnailResult {
        thumbnail_data_url: thumb,
    })
}
