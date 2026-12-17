//! 外部任务的执行封顶（Q315）：与 [`super::tier::Tier`] 正交，由宿主按任务来源推导，Agent 改不了。
//!
//! - 外部来源（GitHub / 飞书 / 同事 / 公开准入等外部的人发起）的任务派给 Agent 后，整条归属链上的
//!   会话封顶为 [`ExecCap::NoExec`]：不能在本机执行命令、开终端、跑脚本、开浏览器、联网读取、调插件、
//!   调 MCP、跑代码节点（[`ExecCategory`] 全部类别）。文件读写与代码托管 / issue / cicd 通道不在此列。
//! - 本人在接入卡片或任务详情页「放开」后（intake 事件 `exec_cap`），封顶变 [`ExecCap::LocalEdit`]：
//!   [`EXEC_CAP_RELEASE_SCOPE`] 里的类别恢复，但原有守门（`external_gate`、`guard_channel`、
//!   `indirect_gate`、`terminal_gate`、越档重校）照旧接管，见 `released_guard`。
//! - 推导与 fail-closed 规则在 [`super::exec_cap_derive`]。
//!
//! 外部任务会话一律不注入任何 secret_env（代码托管令牌与用户手工条目都不注入），放开到 `local_edit`
//! 也不注入，secret_env 工具入口也拒绝：放开的是执行能力，不交出密钥（[`external_session_blocking`]）。

use super::codes::ISSUE_EXEC_CAP_DENIED;
use super::exec_cap_derive::{derive_blocking, derive_blocking_checked, DeriveFault, Derived};
use std::path::{Path, PathBuf};

/// 外部任务会话的执行封顶。没有封顶（非外部会话）时推导结果为 [`Derived::Free`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecCap {
    /// 默认：不在本机执行任何东西。
    NoExec,
    /// 本人已放开：恢复本地执行、浏览器（只读）、联网读取，其余守门照旧。
    LocalEdit,
}

pub const CAP_NO_EXEC: &str = "no_exec";
pub const CAP_LOCAL_EDIT: &str = "local_edit";

impl ExecCap {
    pub fn as_str(self) -> &'static str {
        match self {
            ExecCap::NoExec => CAP_NO_EXEC,
            ExecCap::LocalEdit => CAP_LOCAL_EDIT,
        }
    }
}

/// 受封顶约束的执行类别（wire 值见 `as_str`，sidecar `app.issues_gate.constants` 同名同值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecCategory {
    OneShot,
    Persistent,
    Remote,
    TerminalWrite,
    ScriptPath,
    SkillScript,
    Browser,
    WebFetch,
    WebSearch,
    PluginWorker,
    PluginWorkspace,
    TaskGraph,
    McpCall,
    CodeRun,
    /// Agent 经 `/secure/cli/install/commit` 在本机执行安装器（winget / npm / pip）。
    CliInstall,
}

impl ExecCategory {
    pub const ALL: [ExecCategory; 15] = [
        ExecCategory::OneShot,
        ExecCategory::Persistent,
        ExecCategory::Remote,
        ExecCategory::TerminalWrite,
        ExecCategory::ScriptPath,
        ExecCategory::SkillScript,
        ExecCategory::Browser,
        ExecCategory::WebFetch,
        ExecCategory::WebSearch,
        ExecCategory::PluginWorker,
        ExecCategory::PluginWorkspace,
        ExecCategory::TaskGraph,
        ExecCategory::McpCall,
        ExecCategory::CodeRun,
        ExecCategory::CliInstall,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ExecCategory::OneShot => "oneshot",
            ExecCategory::Persistent => "persistent",
            ExecCategory::Remote => "remote",
            ExecCategory::TerminalWrite => "terminal_write",
            ExecCategory::ScriptPath => "script_path",
            ExecCategory::SkillScript => "skill_script",
            ExecCategory::Browser => "browser",
            ExecCategory::WebFetch => "web_fetch",
            ExecCategory::WebSearch => "web_search",
            ExecCategory::PluginWorker => "plugin_worker",
            ExecCategory::PluginWorkspace => "plugin_workspace",
            ExecCategory::TaskGraph => "task_graph",
            ExecCategory::McpCall => "mcp_call",
            ExecCategory::CodeRun => "code_run",
            ExecCategory::CliInstall => "cli_install",
        }
    }

    /// wire 取值 → 类别；认不出返回 `None`（路由按参数错误拒绝）。
    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.as_str() == value)
    }
}

/// 放开到 [`ExecCap::LocalEdit`] 后恢复的类别。全部类别都在内：放开后的边界交给各自原有的守门
/// （`released_guard`），这里不再叠一层。
pub const EXEC_CAP_RELEASE_SCOPE: [ExecCategory; 15] = ExecCategory::ALL;

/// 封顶下这一类是否放行（只看封顶；放行后仍要过原有守门）。
pub fn exec_cap_allows(cap: ExecCap, category: ExecCategory) -> bool {
    match cap {
        ExecCap::NoExec => false,
        ExecCap::LocalEdit => EXEC_CAP_RELEASE_SCOPE.contains(&category),
    }
}

/// 放开后这一类由哪道原有守门接管（报告与测试用；名字就是模块路径）。
#[cfg(test)]
pub fn released_guard(category: ExecCategory) -> &'static str {
    match category {
        ExecCategory::OneShot | ExecCategory::Remote => {
            "issues::gate::guard_shell（越档重校 + 推送阻断）"
        }
        ExecCategory::Persistent | ExecCategory::TerminalWrite => {
            "issues::terminal_gate（受约束会话不开常驻终端、不写终端）"
        }
        ExecCategory::ScriptPath
        | ExecCategory::PluginWorker
        | ExecCategory::PluginWorkspace
        | ExecCategory::TaskGraph => "issues::indirect_gate（受约束会话不间接执行）",
        ExecCategory::SkillScript => "skill 沙箱（不能再调工具）",
        ExecCategory::Browser => "issues::external_gate::deny_browser_write（只读）",
        ExecCategory::WebFetch | ExecCategory::WebSearch => "只读联网（GET / 搜索，不带本机凭据）",
        ExecCategory::McpCall => "issues::external_gate::guard_channel（按对外发消息档重校）",
        ExecCategory::CodeRun => "code-worker 子进程（宿主进程树托管、超时终止）",
        ExecCategory::CliInstall => "security::approval_ticket（本人逐次批准 + 一次性审批记录）",
    }
}

/// 调用来自谁：本人（宿主命令、终端面板）直接放行；Agent（经 sidecar 的 Gateway 路由）要推导。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecOrigin {
    User,
    Agent,
}

/// 拒绝：`code` 固定为 [`ISSUE_EXEC_CAP_DENIED`]，`message` 以 `CODE: ` 开头，写清原因与放开入口。
/// 查不清时 `reason` 带 `ISSUE_GATE_*` 原因码（如任务库忙 `ISSUE_GATE_STORE_BUSY`），对外拒绝码不变。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecCapDenied {
    pub code: &'static str,
    pub message: String,
    pub reason: Option<&'static str>,
}

impl std::fmt::Display for ExecCapDenied {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// 推导结果 → 这一类放不放行。
pub fn verdict(found: &Derived, category: ExecCategory) -> Result<(), ExecCapDenied> {
    match found {
        Derived::Free => Ok(()),
        Derived::Capped { cap, why, .. } if !exec_cap_allows(*cap, category) => {
            Err(denied(*cap, category, why))
        }
        Derived::Capped { .. } => Ok(()),
    }
}

pub(crate) fn denied(cap: ExecCap, category: ExecCategory, why: &str) -> ExecCapDenied {
    denied_with(cap, category, why, None)
}

/// 查不清（库忙 / 读不了 / 归属链查不清）时的拒绝：按 `NoExec`，`reason` 与消息里都带原因码。
pub(crate) fn unclear_denied(category: ExecCategory, fault: &DeriveFault) -> ExecCapDenied {
    denied_with(ExecCap::NoExec, category, &fault.why, Some(fault.code))
}

fn denied_with(
    cap: ExecCap,
    category: ExecCategory,
    why: &str,
    reason: Option<&'static str>,
) -> ExecCapDenied {
    tracing::warn!(
        code = ISSUE_EXEC_CAP_DENIED,
        cap = cap.as_str(),
        category = category.as_str(),
        reason = reason.unwrap_or_default(),
        why,
        "issues exec cap denied"
    );
    let reason_note = reason.map(|r| format!("[{r}] ")).unwrap_or_default();
    ExecCapDenied {
        code: ISSUE_EXEC_CAP_DENIED,
        message: format!(
            "{ISSUE_EXEC_CAP_DENIED}: {reason_note}{why}，执行封顶 {}，不能在本机执行（{}）；文件读写与代码托管通道不受影响。\
             如需执行，请本人在任务详情页点「放开」",
            cap.as_str(),
            category.as_str()
        ),
        reason,
    }
}

/// 同步判定：查不清时以 `NoExec` 拒绝并带原因码。结论走 [`super::exec_cap_cache`] 的短缓存。
pub fn guard_blocking(
    user_root: &Path,
    thread: Option<&str>,
    category: ExecCategory,
) -> Result<(), ExecCapDenied> {
    match derive_blocking_checked(user_root, thread) {
        Ok(found) => verdict(&found, category),
        Err(fault) => Err(unclear_denied(category, &fault)),
    }
}

/// Gateway 路由用的异步入口。查清了的结论按 `(user_root, thread)` 短缓存
/// （[`super::exec_cap_cache::EXEC_CAP_CACHE_TTL`]），任务 / 投递 / 待接入变更与作用域注销时即时失效；
/// 读库失败不写缓存、也不拿旧缓存放行。
pub async fn guard(
    user_root: PathBuf,
    thread: Option<String>,
    origin: ExecOrigin,
    category: ExecCategory,
) -> Result<(), ExecCapDenied> {
    if origin == ExecOrigin::User {
        return Ok(());
    }
    let thread = super::binding::thread_of(thread);
    tokio::task::spawn_blocking(move || guard_blocking(&user_root, thread.as_deref(), category))
        .await
        .map_err(|e| denied(ExecCap::NoExec, category, &format!("判定中断（{e}）")))?
}

/// 同步入口：推导当前会话的封顶（`/secure/issue/exec-gate` 与令牌注入用；同样走短缓存）。
pub fn derive_for(user_root: &Path, thread: Option<&str>) -> Derived {
    let thread = super::binding::thread_of(thread.map(str::to_owned));
    derive_blocking(user_root, thread.as_deref())
}

/// 是否外部任务会话（推导出任何封顶，含查不清）：secret_env 注入据此整体跳过。fail-closed。
pub fn external_session_blocking(user_root: &Path, thread: Option<&str>) -> bool {
    !matches!(derive_for(user_root, thread), Derived::Free)
}

/// [`external_session_blocking`] 的异步入口（查库放到 blocking 线程）；判定任务中断按外部。
/// 路由（cicd 令牌注入、secret_env）与 agent 浏览器登录态隔离共用。
pub async fn external_session(user_root: PathBuf, thread: Option<&str>) -> bool {
    let thread = thread.map(str::to_owned);
    tokio::task::spawn_blocking(move || external_session_blocking(&user_root, thread.as_deref()))
        .await
        .unwrap_or(true)
}
