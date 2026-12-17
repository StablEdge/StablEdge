//! 删项目、把本地项目转成联调组的主体：图形版命令（`commands/workspace`，只在 gui 下编）与纯终端
//! 宿主的手机随行业务层（`mobile::business::headless`）共用，两边行为一致。
//!
//! 调用方先拿账号作用域写守卫（`scope_guard::account_write_guard`：持作用域读锁、核维护期 / 切换期 /
//! 作用域令牌），再调这里的 `*_in_scope`。图形版的令牌来自前端，宿主自己签发当前令牌；图形版另把
//! 窗口登记到项目上（`claim_for_window`），宿主没有窗口，不登记。
use std::path::{Path, PathBuf};

use crate::commands::storage::thread_manage;
use crate::state::AppState;
use crate::storage::db::WorkspaceRow;
use crate::storage::workspace_convert::{convert_local_to_composite, ConvertMemberSpec};
use crate::storage::workspace_ops::{
    delete_workspace_records, set_active_uuid, workspace_delete_plan,
};

use super::workspace_core::list_changed;
use super::workspace_sync::sync_runtime;

/// 删除项目后要清掉的对话本机文件：`<id>.json`、`<id>_outputs.json`（目录另删）。
const THREAD_FILE_SUFFIXES: [&str; 2] = [".json", "_outputs.json"];

/// 主体的失败：图形版按类别换成各自的错误码，宿主按 [`WorkspaceHostError::message`] 回手机。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WorkspaceHostError {
    /// 读写库或同步运行时失败（图形版 `WORKSPACE_OP_FAILED`）；`op` 是步骤名。
    Op { op: &'static str, reason: String },
    /// 联调组成员声明不合法（图形版 `WORKSPACE_COMPOSITE_MEMBER_INVALID`）。
    MemberInvalid(String),
}

impl WorkspaceHostError {
    fn op(op: &'static str, reason: impl std::fmt::Display) -> Self {
        Self::Op {
            op,
            reason: reason.to_string(),
        }
    }

    /// 与图形版错误的 message 同文（`ws_err` 的「步骤: 原因」或成员校验原因）。
    pub(crate) fn message(&self) -> String {
        match self {
            Self::Op { op, reason } => format!("{op}: {reason}"),
            Self::MemberInvalid(reason) => reason.clone(),
        }
    }
}

/// 删除项目：只从 StablEdge 移除 workspace 记录并级联删除该项目下的对话（调用方已持作用域写守卫）。
/// 项目目录是用户自己的数据，**绝不**随之删除；再次打开同一目录会经 `.sd` 标记复用原 uuid。
///
/// 记录删掉后广播 `workspace_order_changed`（项目清单变了）。
/// 返回被删的对话 id（项目已不存在时为空，什么也不做）；图形版前端随后对它们逐条 `deleteThread`
/// （停流、清理），宿主照做。
pub(crate) async fn delete_in_scope(
    state: &AppState,
    uuid: &str,
) -> Result<Vec<String>, WorkspaceHostError> {
    let _index_guard = state.conversations_index_lock.lock().await;
    let user_root = state.user_root();
    let Some(plan) = workspace_delete_plan(&user_root, uuid)
        .map_err(|e| WorkspaceHostError::op("delete.plan", e))?
    else {
        return Ok(Vec::new());
    };
    delete_workspace_records(&user_root, uuid)
        .map_err(|e| WorkspaceHostError::op("delete.records", e))?;
    list_changed("workspace_delete");
    crate::commands::cicd_conversations::forget_threads(state, &plan.thread_ids);
    crate::commands::cicd_conversations::forget_workspace(state, uuid);
    for thread_id in &plan.thread_ids {
        state.terminal.kill_agent_thread(thread_id).await;
        delete_thread_files(&state.conversations_dir(), thread_id);
    }
    crate::git_worktree::sandbox::spawn_purge(user_root);
    revoke_sandbox_grants(plan.local_path);
    sync_runtime(state)
        .await
        .map_err(|e| WorkspaceHostError::op("delete.sync", e))?;
    Ok(plan.thread_ids)
}

/// 删完项目后逐条删除其下对话（同图形版前端对每条 `deleteThread`：停流、删除；库里已删，清理幂等）。
/// 手机随行与终端桥共用；通知侧栏与终端由调用方在之后逐条做。返回第一条失败的 message。
pub(crate) async fn delete_project_threads(
    state: &AppState,
    thread_ids: &[String],
) -> Result<(), String> {
    let mut first_error = None;
    for thread_id in thread_ids {
        // 删项目是自动逐条删，不连带子代理对话（Q-286-6），同图形版 deleteProject。
        if let Err(error) = thread_manage::delete(state, thread_id, false).await {
            tracing::warn!(code = %error.code, "project delete: thread cleanup failed");
            first_error.get_or_insert(error.message);
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// 把本地项目原地转成联调组（uuid 与已有对话绑定不变），设为当前项目并同步运行时
/// （调用方已持作用域写守卫）；落库后广播 `workspace_order_changed`。
pub(crate) async fn convert_in_scope(
    state: &AppState,
    uuid: &str,
    specs: Vec<ConvertMemberSpec>,
) -> Result<WorkspaceRow, WorkspaceHostError> {
    let user_root = state.user_root();
    let row = convert_local_to_composite(&user_root, uuid, specs)
        .map_err(WorkspaceHostError::MemberInvalid)?;
    list_changed("workspace_convert_to_composite");
    set_active_uuid(&user_root, Some(&row.uuid))
        .map_err(|e| WorkspaceHostError::op("convert_to_composite.active", e))?;
    sync_runtime(state)
        .await
        .map_err(|e| WorkspaceHostError::op("convert_to_composite.sync", e))?;
    Ok(row)
}

/// 删项目后清掉其下对话的本机文件（目录与两份 json）；不存在不算错，别的失败只记日志。
fn delete_thread_files(conversations_dir: &Path, thread_id: &str) {
    let thread_dir = conversations_dir.join(thread_id);
    if let Err(e) = std::fs::remove_dir_all(&thread_dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(
                thread_id,
                dir = %thread_dir.display(),
                error = %e,
                "workspace_delete: remove thread directory failed"
            );
        }
    }
    for suffix in THREAD_FILE_SUFFIXES {
        let _ = std::fs::remove_file(conversations_dir.join(format!("{thread_id}{suffix}")));
    }
}

/// 本地项目才有 `local_path`。目录是用户数据、不随记录删除，但脚本沙箱铺在上面的持久授权要撤掉
/// （后台线程，不阻塞调用方）。
fn revoke_sandbox_grants(local_path: Option<PathBuf>) {
    if let Some(path) = local_path {
        crate::security::sandbox::spawn_workspace_grant_revoke(path);
    }
}

#[cfg(test)]
#[path = "workspace_host_tests.rs"]
mod tests;
