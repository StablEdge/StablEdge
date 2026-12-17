//! 手机终端（配对方案 §6.24，方案原稿在手机仓库 `docs/desktop/手机终端-进度流输入终止.md`）：
//! `terminal.read` / `terminal.write` / `terminal.kill` / `terminal.watch` / `terminal.unwatch`。
//! 两种模式都在登记点先截下由宿主处理（同 `inbox.rs`），不转前端：终端状态本来就在
//! `AppState.terminal`。订阅与 `terminal.output` 推送在 [`super::terminal_watch`]。
//!
//! - 归属：只认 Agent 在这个对话里开的终端（`TerminalSessionInfo.thread_id == conversation_id`），
//!   别的对话的、用户自己开的、已清理的一律 `not_found`，手机不能借 id 读写别处的终端；
//! - 写入与终止等同电脑上的用户操作（`TerminalOwner::User`），不弹审批；仍受「手机连接」总闸控制。
//!   手机安全档（docs/mode/手机安全档契约.md）只拦 `plugin.toggle`，对这几帧没有额外限制；
//! - 写入内容可能有口令：日志只记字节数，回执和错误里都不带原文。
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

use super::super::events::MobileInboundPayload;
use super::super::protocol::types;
use super::headless::ack::{self, code, fail, ok, Ack, Fail};
use super::terminal_watch;
use crate::state::AppState;
use crate::terminal::{TerminalOwner, TerminalSessionInfo, TerminalStatus};

/// 这里接的帧类型。
const KINDS: &[&str] = &[
    types::TERMINAL_READ,
    types::TERMINAL_WATCH,
    types::TERMINAL_UNWATCH,
    types::TERMINAL_WRITE,
    types::TERMINAL_KILL,
];
/// `terminal.read` 一次最多回这么多原始字节（也是缺省值）。
pub(super) const READ_MAX_BYTES: usize = 32 * 1024;
/// `terminal.write` 一次最多写这么多 UTF-8 字节。
const INPUT_MAX_BYTES: usize = 4096;

/// 本功能新增的回执码（手机认不出的码一律按普通失败显示 `message`）。
pub(super) mod wire {
    pub const TERMINAL_EXITED: &str = "terminal_exited";
    pub const TOO_LARGE: &str = "too_large";
}

pub(super) mod field {
    pub const CONVERSATION_ID: &str = "conversation_id";
    pub const TERMINAL_ID: &str = "terminal_id";
    pub const FROM_CURSOR: &str = "from_cursor";
    pub const MAX_BYTES: &str = "max_bytes";
    pub const INPUT: &str = "input";
}

mod msg {
    pub const BAD_TARGET: &str = "conversation_id and terminal_id are required";
    pub const BAD_CURSOR: &str = "from_cursor must be a non-negative integer";
    pub const BAD_INPUT: &str = "input must be a non-empty string";
    pub const TOO_LARGE: &str = "input is longer than 4096 bytes";
    pub const GONE: &str = "terminal is closed";
    pub const EXITED: &str = "terminal is no longer running";
    pub const NOT_READY: &str = "desktop is not ready";
    pub const FAILED: &str = "desktop could not reach the terminal";
    pub const UNSUPPORTED: &str = "unsupported";
}

/// 这一帧由宿主的终端处理接手。
pub(super) fn handles(kind: &str) -> bool {
    KINDS.contains(&kind)
}

/// 接手一帧：异步处理完回执给发来的那台手机。
pub(super) fn deliver(payload: MobileInboundPayload) {
    crate::runtime::spawn_background(async move {
        let MobileInboundPayload {
            device_id,
            frame_id,
            kind,
            body,
        } = payload;
        let ack = handle(&device_id, &kind, &body).await;
        ack::reply(&device_id, &frame_id, &kind, ack);
    });
}

/// 手机指明的终端。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Target {
    pub conversation_id: String,
    pub terminal_id: String,
}

impl Target {
    pub(super) fn parse(body: &Value) -> Result<Self, Fail> {
        let text = |key| {
            body.get(key)
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned)
        };
        match (text(field::CONVERSATION_ID), text(field::TERMINAL_ID)) {
            (Some(conversation_id), Some(terminal_id)) => Ok(Self {
                conversation_id,
                terminal_id,
            }),
            _ => Err(Fail::new(code::BAD_REQUEST, msg::BAD_TARGET)),
        }
    }
}

async fn handle(device_id: &str, kind: &str, body: &Value) -> Ack {
    if kind == types::TERMINAL_UNWATCH {
        terminal_watch::stop(device_id);
        return ok();
    }
    let target = Target::parse(body)?;
    let state = crate::host::try_app_state()
        .ok_or_else(|| Fail::new(code::DESKTOP_UNAVAILABLE, msg::NOT_READY))?;
    let info = owned(&state.terminal.list().await, &target)
        .cloned()
        .ok_or_else(|| Fail::new(code::NOT_FOUND, msg::GONE))?;
    match kind {
        types::TERMINAL_READ => read(state, &target, body).await,
        types::TERMINAL_WATCH => {
            let from = optional_cursor(body)?;
            terminal_watch::start(state, device_id, target, from).await
        }
        types::TERMINAL_WRITE => write(state, &target, &info, body).await,
        types::TERMINAL_KILL => kill(state, &target, &info).await,
        _ => fail(code::BAD_REQUEST, msg::UNSUPPORTED),
    }
}

/// 归属校验：这个对话里 Agent 开的那个终端。
pub(super) fn owned<'a>(
    sessions: &'a [TerminalSessionInfo],
    target: &Target,
) -> Option<&'a TerminalSessionInfo> {
    sessions.iter().find(|session| {
        session.shell_id == target.terminal_id
            && session.thread_id.as_deref() == Some(target.conversation_id.as_str())
    })
}

/// `from_cursor`：省略或 `null` 为 `None`；给了就必须是非负整数。
pub(super) fn optional_cursor(body: &Value) -> Result<Option<u64>, Fail> {
    match body.get(field::FROM_CURSOR) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_u64()
            .map(Some)
            .ok_or_else(|| Fail::new(code::BAD_REQUEST, msg::BAD_CURSOR)),
    }
}

/// `max_bytes`：缺省、非正整数按上限；超过上限按上限。
pub(super) fn max_bytes(body: &Value) -> usize {
    body.get(field::MAX_BYTES)
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .map_or(READ_MAX_BYTES, |value| (value as usize).min(READ_MAX_BYTES))
}

/// 线上的状态串，同 `TerminalStatus` 的 serde 形状（`running` / `exited` / `killed` / `failed`）。
pub(super) fn status_value(status: TerminalStatus) -> Value {
    serde_json::to_value(status).unwrap_or(Value::Null)
}

/// 从一段原始字节里切出一页：`data` 是从 `chunk_cursor - data.len()` 起的字节，`end` 是此刻的总游标。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Page<'a> {
    pub start: u64,
    pub cursor: u64,
    pub bytes: &'a [u8],
    pub more: bool,
}

pub(super) fn cut(data: &[u8], chunk_cursor: u64, max: usize, end: u64) -> Page<'_> {
    let start = chunk_cursor.saturating_sub(data.len() as u64);
    let bytes = &data[..data.len().min(max)];
    let cursor = start + bytes.len() as u64;
    Page {
        start,
        cursor,
        bytes,
        more: cursor < end.max(chunk_cursor),
    }
}

fn gone(_: crate::security::error::SecurityError) -> Fail {
    Fail::new(code::NOT_FOUND, msg::GONE)
}

async fn read(state: &'static AppState, target: &Target, body: &Value) -> Ack {
    let from = optional_cursor(body)?;
    let max = max_bytes(body);
    let terminal = &state.terminal;
    let head = terminal
        .read_chunk(&target.terminal_id, u64::MAX)
        .await
        .map_err(gone)?;
    let start = from.unwrap_or_else(|| head.cursor.saturating_sub(max as u64));
    let chunk = terminal
        .read_chunk(&target.terminal_id, start)
        .await
        .map_err(gone)?;
    let data = STANDARD.decode(&chunk.data_base64).unwrap_or_default();
    let page = cut(&data, chunk.cursor, max, head.cursor);
    Ok(json!({
        "status": status_value(chunk.status),
        "exit_code": chunk.exit_code,
        "start_cursor": page.start,
        "cursor": page.cursor,
        "data": STANDARD.encode(page.bytes),
        "truncated": chunk.truncated,
        "more": page.more,
    }))
}

/// 输入的形状与长度；错误信息里不带原文。
pub(super) fn check_input(body: &Value) -> Result<&str, Fail> {
    let input = body
        .get(field::INPUT)
        .and_then(Value::as_str)
        .filter(|input| !input.is_empty())
        .ok_or_else(|| Fail::new(code::BAD_REQUEST, msg::BAD_INPUT))?;
    if input.len() > INPUT_MAX_BYTES {
        return Err(Fail::new(wire::TOO_LARGE, msg::TOO_LARGE));
    }
    Ok(input)
}

async fn write(
    state: &'static AppState,
    target: &Target,
    info: &TerminalSessionInfo,
    body: &Value,
) -> Ack {
    let input = check_input(body)?;
    if info.status.is_terminal() {
        return fail(wire::TERMINAL_EXITED, msg::EXITED);
    }
    let terminal = &state.terminal;
    if terminal
        .write(&target.terminal_id, input, TerminalOwner::User)
        .await
        .is_err()
    {
        return Err(after_failure(state, target).await);
    }
    tracing::info!(bytes = input.len(), "mobile terminal input written");
    ok()
}

async fn kill(state: &'static AppState, target: &Target, info: &TerminalSessionInfo) -> Ack {
    if info.status.is_terminal() {
        return ok();
    }
    match state
        .terminal
        .kill(&target.terminal_id, TerminalOwner::User)
        .await
    {
        Ok(()) => ok(),
        Err(_) => match after_failure(state, target).await {
            // 和别处同时结束：已经不在运行，幂等算成功。
            failure if failure.code == wire::TERMINAL_EXITED => ok(),
            failure => Err(failure),
        },
    }
}

/// 写入 / 终止失败后看终端现状：已清理 `not_found`，已结束 `terminal_exited`，否则 `internal`。
async fn after_failure(state: &'static AppState, target: &Target) -> Fail {
    match state
        .terminal
        .read_chunk(&target.terminal_id, u64::MAX)
        .await
    {
        Err(_) => Fail::new(code::NOT_FOUND, msg::GONE),
        Ok(head) if head.status.is_terminal() => Fail::new(wire::TERMINAL_EXITED, msg::EXITED),
        Ok(_) => Fail::new(code::INTERNAL, msg::FAILED),
    }
}

#[cfg(test)]
#[path = "terminal_tests.rs"]
mod tests;
