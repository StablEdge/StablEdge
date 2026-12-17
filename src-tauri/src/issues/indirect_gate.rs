//! 间接执行守门：受任务约束的会话不许用「绕开 shell 分档、间接执行脚本或代码」的 Agent 工具。
//!
//! [`super::gate::guard_shell`] 只管 `/secure/shell/execute` 传进来的命令。任务图这条路不经过它：
//! 建图 / 改图 / 设定时 / 运行。脚本节点经 `commands/task_exec.rs` 的 `run_oneshot` 执行，代码节点经
//! sidecar `/api/v1/code/run` 或 webview 执行，定时任务更是在没有会话上下文时执行；这些执行点都拿不到
//! 发起它的 thread。Skill 脚本经评估不拦（沙箱内执行、不能再调工具）。
//!
//! 插件 Worker（[`IndirectAction::PluginWorker`]）：trusted / unrestricted 档的 Worker 与本机用户同权限，
//! 插件授权与任务分档是两套体系，受约束会话整类禁用。`plugin_workspace.invoke_action` 同类：iframe
//! 收到动作后能经桥再调 Worker（桥上不带 thread）。除 sidecar 两层外，宿主的
//! `/secure/plugin/worker/invoke` 与 `/secure/plugin/workspace/action`（`invoke_action`）也按请求里的
//! thread 再判一次（[`guard`]），sidecar 漏判也拦得住。
//!
//! 所以拦在 Agent 工具这一层：sidecar 拼工具列表与执行工具前都经 `/secure/issue/exec-gate` 问这里。
//! 「是否受约束」与终端守门同口径（[`super::binding::constraint`]）：
//! - 请求没带 thread_id、本机没有 `issues.db`、归属链上没有 open 任务：放行；
//! - 查不清：fail-closed，返回对应的 `ISSUE_GATE_*`；
//! - 归属链上有 open 任务：以 [`ISSUE_INDIRECT_EXEC_DENIED`] 拒绝。

use super::binding::{constraint_blocking, thread_of, Constraint};
use super::codes::ISSUE_INDIRECT_EXEC_DENIED;
use std::path::PathBuf;

/// 间接执行的动作类别（wire 取值见各常量，sidecar `app.issues_gate.constants` 同名同值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndirectAction {
    /// 任务图 / 自动化 / 定时任务的建图、改图与运行。
    TaskGraph,
    /// `plugin_worker` 与 `plugin_workspace(action=invoke_action)`。
    PluginWorker,
    /// `terminal(action=execute, script_path=...)`：[`super::gate::guard_shell`] 只拿到「解释器 + 路径」，
    /// 看不到脚本内容；脚本在判定后、执行前仍可被改写，内容判定做不可靠，所以受约束会话直接拒。
    ScriptPath,
}

pub const ACTION_TASK_GRAPH: &str = "task_graph";
pub const ACTION_PLUGIN_WORKER: &str = "plugin_worker";
pub const ACTION_SCRIPT_PATH: &str = "script_path";

impl IndirectAction {
    pub const ALL: [IndirectAction; 3] = [
        IndirectAction::TaskGraph,
        IndirectAction::PluginWorker,
        IndirectAction::ScriptPath,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            IndirectAction::TaskGraph => ACTION_TASK_GRAPH,
            IndirectAction::PluginWorker => ACTION_PLUGIN_WORKER,
            IndirectAction::ScriptPath => ACTION_SCRIPT_PATH,
        }
    }

    /// wire 取值 → 动作；认不出返回 `None`（路由按参数错误拒绝）。
    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|action| action.as_str() == value)
    }
}

/// 拒绝：`code` 是 [`ISSUE_INDIRECT_EXEC_DENIED`] 或对应的 `ISSUE_GATE_*`，`message` 以 `CODE: ` 开头。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndirectDenied {
    pub code: &'static str,
    pub message: String,
}

pub(crate) fn verdict(found: Constraint, action: IndirectAction) -> Result<(), IndirectDenied> {
    match found {
        Constraint::Free => Ok(()),
        Constraint::Unclear { code, why } => Err(denied(code, action, &why)),
        Constraint::Bound { issue_id } => Err(denied(
            ISSUE_INDIRECT_EXEC_DENIED,
            action,
            &format!("会话受任务 {issue_id} 的授权约束"),
        )),
    }
}

fn denied(code: &'static str, action: IndirectAction, why: &str) -> IndirectDenied {
    tracing::warn!(
        code,
        action = action.as_str(),
        why,
        "issues indirect exec gate denied"
    );
    IndirectDenied {
        code,
        message: format!(
            "{code}: {why}，受任务约束的会话不能间接执行脚本或代码（{}），请改用 terminal oneshot 执行，越档动作仍按任务授权重校",
            action.as_str()
        ),
    }
}

/// Gateway 路由用的异步入口。没有 thread 的调用不归任何任务，放行（与终端守门一致）。
pub async fn guard(
    user_root: PathBuf,
    thread: Option<String>,
    action: IndirectAction,
) -> Result<(), IndirectDenied> {
    let Some(thread) = thread_of(thread) else {
        return Ok(());
    };
    tokio::task::spawn_blocking(move || verdict(constraint_blocking(&user_root, &thread), action))
        .await
        .map_err(|e| IndirectDenied {
            code: ISSUE_INDIRECT_EXEC_DENIED,
            message: format!("{ISSUE_INDIRECT_EXEC_DENIED}: {e}"),
        })?
}
