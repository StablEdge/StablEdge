//! `edit` 域：就地编辑相关的宿主命令。
//!
//! 本域承载"让 agent 直接编辑用户源文件"所需的宿主能力，与 in/out 中转模型
//! 解耦（见 `docs/工程化强制性要求.md` SEC1/SEC5）：
//! - [`edit_grant_path`]：把用户附件所在目录加入 `FileSecurityGuard` 的会话授权，
//!   使工作区外的源文件可被就地读写（显式、用户发起，越权仍由守卫拒绝）。
//!
//! 对话改动汇总（保留 / 撤销）见 `edit_changes` 命令；路径安全与基线编排下沉到
//! `crate::edit_cache` 域。

use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::edit_cache;
use crate::state::AppState;

/// `edit` 域错误码。与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.EDIT_*`
/// 一一对齐。
pub mod codes {
    /// 会话授权失败（路径不存在 / 无法 canonicalize）。
    pub const GRANT_FAILED: &str = "EDIT_GRANT_FAILED";
    /// 对话改动汇总的读写失败（后台任务异常）。
    pub const CHANGES_FAILED: &str = "EDIT_CHANGES_FAILED";
}

/// 授予当前会话对 `path`（用户附件本身）的文件访问权限。
///
/// 用于"附件就地编辑"：附件可能落在活动工作区之外，授权后 agent 才能经安全网关
/// 读写其源文件。只授权该附件本身（非其父目录，SEC5 最小授权）。路径必须真实存在
/// （canonicalize 失败即拒绝，避免授权幽灵路径）。
#[tauri::command]
#[specta::specta]
pub async fn edit_grant_path(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "edit_grant_path";
    let target = edit_cache::grant_target_for(&path).map_err(|e| {
        SerializableError::new(
            codes::GRANT_FAILED,
            format!("{OP}: len={}: {e}", path.len()),
        )
    })?;
    state.fs_guard.write().await.grant_session_path(target);
    Ok(())
}
