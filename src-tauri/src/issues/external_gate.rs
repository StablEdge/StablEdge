//! 对外发消息守门：受任务约束的会话经非终端工具对外发消息、触发外部动作前，按
//! [`Tier::ExternalMessage`] 重校，或直接拒绝（Q136-C9 P2）。
//!
//! [`super::gate::guard_shell`] 只管 shell 命令。下面这些工具不经 shell，却同样会把东西发到本机之外：
//! - 对话间消息（`/secure/peer/send|reply|create|create/target`）、MCP 调用（`/secure/mcp/call`）、
//!   CI/CD 写操作（`/secure/cicd` 的 run / rerun / cancel / download）：走 [`guard_external`]，
//!   与越档重校同口径（[`super::gate::guard`]）。授权不到这一档就拒绝并把任务转「等我审」
//!   （`ISSUE_MANDATE_DENIED`）；归属查不清时 fail-closed（`ISSUE_GATE_*`）。
//! - 浏览器写动作（click / type / js / login / fill_generated_password）：一个页面上的点击可能就是
//!   「发送」「提交」「付款」，宿主分不出来，所以受约束会话直接拒绝，不转审（[`ISSUE_BROWSER_WRITE_DENIED`]）；
//!   判定与终端守门同口径（[`super::binding::constraint`]）。只读动作（打开、读文本、截图、标签页）不拦。
//!
//! 判约束用的 thread：浏览器与 MCP 的请求 `thread_id` 在子代理里是未在宿主登记的
//! `subagent-…`，严格归属链会判 `ISSUE_GATE_THREAD_UNKNOWN`。所以 sidecar 另带 `gate_thread_id`
//! （取值与 shell 一致，都是 `fs_scope_thread_id()`），宿主只用它判约束；原 `thread_id` 照旧用于浏览器
//! scope 与审计。`gate_thread_id` 缺失或为空时按 `thread_id` 判，判出查不清照样拒绝，不放宽（[`gate_thread`]）。
//!
//! 没带 thread_id、本机没有 `issues.db`、归属链上没有 open 任务：放行。

use super::binding::{constraint_blocking, thread_of, Constraint};
use super::codes::{
    ISSUE_BROWSER_WRITE_DENIED, ISSUE_GATE_CHAIN_INVALID, ISSUE_GATE_LOOKUP_FAILED,
    ISSUE_GATE_PARENT_MISSING, ISSUE_GATE_STORE_BUSY, ISSUE_GATE_STORE_UNREADABLE,
    ISSUE_GATE_THREAD_UNKNOWN, ISSUE_MANDATE_DENIED,
};
use super::tier::Tier;
use crate::cicd::agent::AgentRequest;
use std::path::PathBuf;

/// 详情里动作与目标之间的分隔。
const DETAIL_SEPARATOR: &str = ": ";

/// [`guard_external`] 的拒绝消息可能带的错误码（消息以 `CODE: ` 开头）。
const EXTERNAL_DENIED_CODES: [&str; 7] = [
    ISSUE_MANDATE_DENIED,
    ISSUE_GATE_THREAD_UNKNOWN,
    ISSUE_GATE_PARENT_MISSING,
    ISSUE_GATE_CHAIN_INVALID,
    ISSUE_GATE_LOOKUP_FAILED,
    ISSUE_GATE_STORE_UNREADABLE,
    ISSUE_GATE_STORE_BUSY,
];
const CODE_SEPARATOR: char = ':';

/// 判约束用的 thread：`gate_thread_id` 非空时用它，否则用请求的 `thread_id`。
pub fn gate_thread(gate: Option<String>, thread: &str) -> Option<String> {
    thread_of(gate).or_else(|| thread_of(Some(thread.to_owned())))
}

/// 按 [`Tier::ExternalMessage`] 重校。不通过返回以错误码开头的消息。
pub async fn guard_external(
    user_root: PathBuf,
    thread: Option<String>,
    detail: String,
) -> Result<(), String> {
    let detail = super::one_shot::clip_detail(&detail);
    super::gate::guard(user_root, thread, Tier::ExternalMessage, detail).await
}

/// 拒绝：`code` 是 `ISSUE_MANDATE_DENIED`、对应的 `ISSUE_GATE_*` 或 [`ISSUE_BROWSER_WRITE_DENIED`]，
/// `message` 以 `CODE: ` 开头。给业务拒绝走 200 + 错误码的路由（peer、MCP）用。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalDenied {
    pub code: &'static str,
    pub message: String,
}

/// [`guard_external`] 的结构化版本：`channel` + `target` 拼成详情。
pub async fn guard_channel(
    user_root: PathBuf,
    thread: Option<String>,
    channel: ExternalChannel,
    target: &str,
) -> Result<(), ExternalDenied> {
    guard_external(user_root, thread, detail(channel, target))
        .await
        .map_err(|message| ExternalDenied {
            code: code_of(&message),
            message,
        })
}

/// CI/CD 请求：只读查询直接放行，写操作按 [`ExternalChannel::Cicd`] 重校。
pub async fn guard_cicd(
    user_root: PathBuf,
    thread: &str,
    request: &AgentRequest,
) -> Result<(), String> {
    let Some(target) = cicd_target(request) else {
        return Ok(());
    };
    let thread = Some(thread.to_owned());
    guard_external(user_root, thread, detail(ExternalChannel::Cicd, &target)).await
}

/// CI/CD 写操作的详情（`run <workflow>` 等）；只读查询返回 `None`。
pub(crate) fn cicd_target(request: &AgentRequest) -> Option<String> {
    let (action, target) = match request {
        AgentRequest::Run { workflow_id, .. } => (CICD_RUN, workflow_id.as_str()),
        AgentRequest::Rerun { run_id } => (CICD_RERUN, run_id.as_str()),
        AgentRequest::Cancel { run_id } => (CICD_CANCEL, run_id.as_str()),
        AgentRequest::Download { run_id, .. } => (CICD_DOWNLOAD, run_id.as_str()),
        _ => return None,
    };
    Some(format!("{action} {target}"))
}

const CICD_RUN: &str = "run";
const CICD_RERUN: &str = "rerun";
const CICD_CANCEL: &str = "cancel";
const CICD_DOWNLOAD: &str = "download";

/// 消息里的错误码；认不出时按授权拒绝处理。
pub(crate) fn code_of(message: &str) -> &'static str {
    EXTERNAL_DENIED_CODES
        .into_iter()
        .find(|code| {
            message
                .strip_prefix(code)
                .is_some_and(|rest| rest.starts_with(CODE_SEPARATOR))
        })
        .unwrap_or(ISSUE_MANDATE_DENIED)
}

/// 对外发消息的通道，拼进审计详情，方便本人在「等我审」里看出是哪条路。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalChannel {
    PeerSend,
    PeerReply,
    PeerCreate,
    PeerCreateTarget,
    McpCall,
    Cicd,
}

impl ExternalChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            ExternalChannel::PeerSend => CHANNEL_PEER_SEND,
            ExternalChannel::PeerReply => CHANNEL_PEER_REPLY,
            ExternalChannel::PeerCreate => CHANNEL_PEER_CREATE,
            ExternalChannel::PeerCreateTarget => CHANNEL_PEER_CREATE_TARGET,
            ExternalChannel::McpCall => CHANNEL_MCP_CALL,
            ExternalChannel::Cicd => CHANNEL_CICD,
        }
    }
}

const CHANNEL_PEER_SEND: &str = "peer send";
const CHANNEL_PEER_REPLY: &str = "peer reply";
const CHANNEL_PEER_CREATE: &str = "peer create";
const CHANNEL_PEER_CREATE_TARGET: &str = "peer create target";
const CHANNEL_MCP_CALL: &str = "mcp call";
const CHANNEL_CICD: &str = "cicd";

/// 审计详情：`<通道>: <目标>`，超长时截断并打上截断标记（[`super::one_shot::clip_detail`]）。
pub fn detail(channel: ExternalChannel, target: &str) -> String {
    super::one_shot::clip_detail(&format!("{}{DETAIL_SEPARATOR}{target}", channel.as_str()))
}

/// 浏览器写动作（wire 取值见各常量，与 `/secure/browser_tool/<动作>` 的路径末段一致）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserWriteAction {
    Click,
    Type,
    Js,
    Login,
    FillGeneratedPassword,
    PressKey,
    /// 仅 `target="user"`：导航用户正在看的标签（agent 自己的浏览器导航只过执行封顶）。
    Navigate,
    /// 仅 `target="user"`：滚动用户正在看的标签（agent 自己的浏览器滚动只过执行封顶）。
    Scroll,
}

pub const BROWSER_CLICK: &str = "click";
pub const BROWSER_TYPE: &str = "type";
pub const BROWSER_JS: &str = "js";
pub const BROWSER_LOGIN: &str = "login";
pub const BROWSER_FILL_GENERATED_PASSWORD: &str = "fill_generated_password";
pub const BROWSER_PRESS_KEY: &str = "press_key";
pub const BROWSER_NAVIGATE: &str = "navigate";
pub const BROWSER_SCROLL: &str = "scroll";

impl BrowserWriteAction {
    #[cfg(test)]
    pub const ALL: [Self; 8] = [
        Self::Click,
        Self::Type,
        Self::Js,
        Self::Login,
        Self::FillGeneratedPassword,
        Self::PressKey,
        Self::Navigate,
        Self::Scroll,
    ];
    pub fn as_str(self) -> &'static str {
        match self {
            BrowserWriteAction::Click => BROWSER_CLICK,
            BrowserWriteAction::Type => BROWSER_TYPE,
            BrowserWriteAction::Js => BROWSER_JS,
            BrowserWriteAction::Login => BROWSER_LOGIN,
            BrowserWriteAction::FillGeneratedPassword => BROWSER_FILL_GENERATED_PASSWORD,
            BrowserWriteAction::PressKey => BROWSER_PRESS_KEY,
            BrowserWriteAction::Navigate => BROWSER_NAVIGATE,
            BrowserWriteAction::Scroll => BROWSER_SCROLL,
        }
    }
}

pub(crate) fn browser_verdict(found: Constraint, action: BrowserWriteAction) -> Result<(), String> {
    match found {
        Constraint::Free => Ok(()),
        Constraint::Unclear { code, why } => Err(browser_denied(code, action, &why)),
        Constraint::Bound { issue_id } => Err(browser_denied(
            ISSUE_BROWSER_WRITE_DENIED,
            action,
            &format!("会话受任务 {issue_id} 的授权约束"),
        )),
    }
}

fn browser_denied(code: &str, action: BrowserWriteAction, why: &str) -> String {
    tracing::warn!(
        code,
        action = action.as_str(),
        why,
        "issues browser write gate denied"
    );
    format!(
        "{code}: {why}，受任务约束的会话不能在浏览器里点击、输入、执行脚本或登录（{}），只读动作（打开、读文本、截图）不受影响",
        action.as_str()
    )
}

/// 浏览器写动作的异步入口。`thread` 由路由按 [`gate_thread`] 算出；没有 thread 时放行。
pub async fn deny_browser_write(
    user_root: PathBuf,
    thread: Option<String>,
    action: BrowserWriteAction,
) -> Result<(), String> {
    let Some(thread) = thread_of(thread) else {
        return Ok(());
    };
    tokio::task::spawn_blocking(move || {
        browser_verdict(constraint_blocking(&user_root, &thread), action)
    })
    .await
    .map_err(|e| format!("{ISSUE_BROWSER_WRITE_DENIED}: {e}"))?
}
