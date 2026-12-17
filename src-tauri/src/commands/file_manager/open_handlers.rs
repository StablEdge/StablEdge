//! 「选择其他应用…」：枚举本机能打开某类文件的程序，按宿主签发的 token 打开（方案 §3.6）。
//!
//! - 前端只拿到 token（程序标识的哈希）、显示名、图标和是否系统默认，拿不到程序路径；
//!   宿主也只接受 token，不接受前端传来的程序路径。
//! - 打开前按扩展名**重新枚举**，token 不在当前候选里就返回
//!   [`FS_OPEN_HANDLER_UNAVAILABLE`]：篡改、过期（程序已卸载）或跨类型挪用的 token
//!   都打不开任何程序。
//! - 可执行与脚本类不出候选（与 `exec_guard` 一致），SSH 远程路径不出。
//! - token 只由程序标识决定、与扩展名无关，所以同一程序在大类设置里可以复用；
//!   某个扩展名下它不是候选时照样被拒绝。
//!
//! 平台实现：Windows 见 `open_handlers_win`（SHAssocEnumHandlers / IAssocHandler::Invoke /
//! SHOpenWithDialog），macOS 见 `open_handlers_mac`（NSWorkspace + `open -a`），其它平台
//! 没有候选。

#[cfg(feature = "gui")]
use super::fs_dispatch::{local_only_error, remote_profile_for};
use super::types::fs_err;
use crate::commands::error::{CommandResult, SerializableError};
use crate::security::exec_guard;
#[cfg(feature = "gui")]
use crate::state::AppState;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(target_os = "macos")]
use super::open_handlers_mac as platform;
#[cfg(target_os = "windows")]
use super::open_handlers_win as platform;

/// 选定的程序已不在该类文件的候选里（被卸载、token 被改过或不属于这个类型）。
/// 前端回退系统默认程序并提示。
pub const FS_OPEN_HANDLER_UNAVAILABLE: &str = "FS_OPEN_HANDLER_UNAVAILABLE";

/// token 的哈希域，换算法时改版本号即可让旧 token 全部失效。
const TOKEN_DOMAIN: &str = "stabledge/open-handler/v1";
/// token 长度（十六进制字符数，取 SHA-256 的前 128 位）。
pub(super) const TOKEN_HEX_LEN: usize = 32;
/// 扩展名长度上限：更长的不是正常文件类型，不枚举。
const MAX_EXT_LEN: usize = 32;
/// 扩展名里除字母数字外允许的字符。
const EXT_EXTRA_CHARS: &[char] = &['_', '-', '+'];

/// 一个候选程序（给前端）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenHandlerInfo {
    /// 宿主签发的不透明标识，打开时原样传回。
    pub token: String,
    pub name: String,
    /// PNG data URL；取不到时为空。
    pub icon: Option<String>,
    /// 是否是该类型当前的系统默认程序。
    pub is_default: bool,
}

/// 平台层枚举出的候选；`identity` 只在宿主内使用（Windows 为程序路径或应用标识 + 显示名，
/// macOS 为 bundle id）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct HandlerCandidate {
    pub identity: String,
    pub name: String,
    pub icon: Option<String>,
    pub is_default: bool,
}

/// 程序标识 → token。
pub(super) fn token_of(identity: &str) -> String {
    let digest = Sha256::new()
        .chain_update(TOKEN_DOMAIN.as_bytes())
        .chain_update([0u8])
        .chain_update(identity.as_bytes())
        .finalize();
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    hex[..TOKEN_HEX_LEN].to_string()
}

fn is_well_formed_token(token: &str) -> bool {
    token.len() == TOKEN_HEX_LEN
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 在本次枚举结果里找 token 对应的候选；找不到返回 `None`（打开被拒）。
pub(super) fn select_by_token(candidates: &[HandlerCandidate], token: &str) -> Option<usize> {
    if !is_well_formed_token(token) {
        return None;
    }
    candidates
        .iter()
        .position(|candidate| token_of(&candidate.identity) == token)
}

pub(super) fn to_info(candidate: HandlerCandidate) -> OpenHandlerInfo {
    OpenHandlerInfo {
        token: token_of(&candidate.identity),
        name: candidate.name,
        icon: candidate.icon,
        is_default: candidate.is_default,
    }
}

/// 同一程序可能被注册多次，按标识去重并保留第一次出现的位置。
pub(super) fn dedupe(candidates: Vec<HandlerCandidate>) -> Vec<HandlerCandidate> {
    let mut out: Vec<HandlerCandidate> = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        if !out.iter().any(|seen| seen.identity == candidate.identity) {
            out.push(candidate);
        }
    }
    out
}

/// 能出「选择其他应用…」的扩展名（小写、不含点）：没有扩展名、过长、含异常字符，
/// 或属于可执行 / 脚本类时为 `None`。
pub(crate) fn offered_ext(path: &Path) -> Option<String> {
    let ext = exec_guard::normalized_extension(path)?;
    let well_formed = !ext.is_empty()
        && ext.len() <= MAX_EXT_LEN
        && ext
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || EXT_EXTRA_CHARS.contains(&c));
    if !well_formed || exec_guard::is_executable_extension(&ext) {
        return None;
    }
    Some(ext)
}

fn unavailable(op: &str) -> SerializableError {
    SerializableError::new(
        FS_OPEN_HANDLER_UNAVAILABLE,
        format!("{op}: the selected app is not available for this file type"),
    )
}

/// 打开前的检查：文件存在、不是可执行类、token 形状正确；返回用于重新枚举的扩展名。
fn check_open_request(op: &'static str, path: &Path, token: &str) -> CommandResult<String> {
    if !path.is_file() {
        return Err(SerializableError::validation(format!(
            "{op}.path: 文件不存在: {}",
            path.display()
        )));
    }
    exec_guard::ensure_system_openable(op, path)?;
    let ext = offered_ext(path).ok_or_else(|| unavailable(op))?;
    if !is_well_formed_token(token) {
        return Err(unavailable(op));
    }
    Ok(ext)
}

/// 按 token 打开本地文件（云盘缓存打开也走这里）；token 不在候选里返回
/// [`FS_OPEN_HANDLER_UNAVAILABLE`]。
pub(crate) async fn open_checked(
    op: &'static str,
    path: PathBuf,
    token: String,
) -> CommandResult<()> {
    let ext = check_open_request(op, &path, &token)?;
    let opened = tokio::task::spawn_blocking(move || platform_open(&path, &ext, &token))
        .await
        .map_err(|e| fs_err(op, "join", e))?
        .map_err(|e| fs_err(op, "invoke", e))?;
    if opened {
        Ok(())
    } else {
        Err(unavailable(op))
    }
}

/// 列出能打开该类文件的程序。`path` 只用来取扩展名，不要求文件存在（设置页按类型列）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_list_open_handlers(
    state: State<'_, AppState>,
    path: String,
) -> CommandResult<Vec<OpenHandlerInfo>> {
    const OP: &str = "fs_list_open_handlers";
    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }
    let Some(ext) = offered_ext(Path::new(&path)) else {
        return Ok(Vec::new());
    };
    let candidates = tokio::task::spawn_blocking(move || platform_list(&ext))
        .await
        .map_err(|e| fs_err(OP, "join", e))?
        .map_err(|e| fs_err(OP, "enumerate", e))?;
    Ok(dedupe(candidates).into_iter().map(to_info).collect())
}

/// 用 `fs_list_open_handlers` 返回的 token 打开文件。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_open_with_handler(
    state: State<'_, AppState>,
    path: String,
    token: String,
) -> CommandResult<()> {
    const OP: &str = "fs_open_with_handler";
    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }
    open_checked(OP, PathBuf::from(path), token).await
}

/// 列表外的程序：弹系统的选择框（Windows「打开方式」对话框 / macOS 选择应用），
/// 用户选定后直接打开，不改系统关联。返回是否已打开（用户取消为 `false`）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_open_with_dialog(state: State<'_, AppState>, path: String) -> CommandResult<bool> {
    const OP: &str = "fs_open_with_dialog";
    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }
    let path = PathBuf::from(path);
    if !path.is_file() {
        return Err(SerializableError::validation(format!(
            "{OP}.path: 文件不存在: {}",
            path.display()
        )));
    }
    exec_guard::ensure_system_openable(OP, &path)?;
    if offered_ext(&path).is_none() {
        return Err(unavailable(OP));
    }
    tokio::task::spawn_blocking(move || platform_dialog(&path))
        .await
        .map_err(|e| fs_err(OP, "join", e))?
        .map_err(|e| fs_err(OP, "dialog", e))
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn platform_list(ext: &str) -> Result<Vec<HandlerCandidate>, String> {
    platform::list(ext)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn platform_open(path: &Path, ext: &str, token: &str) -> Result<bool, String> {
    platform::open(path, ext, token)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn platform_dialog(path: &Path) -> Result<bool, String> {
    platform::dialog(path)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn platform_list(_ext: &str) -> Result<Vec<HandlerCandidate>, String> {
    Ok(Vec::new())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn platform_open(_path: &Path, _ext: &str, _token: &str) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn platform_dialog(_path: &Path) -> Result<bool, String> {
    Err("open-with dialog is not supported on this platform".to_string())
}

#[cfg(test)]
#[path = "open_handlers_tests.rs"]
mod tests;
