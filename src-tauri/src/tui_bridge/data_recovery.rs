//! 纯终端数据找回（方案 C 支5b，N16）：`data_recovery.*`，常量在 `protocol::account_data`。
//!
//! 命令体和图形版「设置 › 数据找回」共用 `commands::data_recovery`（入口收 `&HostContext`）。
//! 作用域令牌由宿主替客户端签（账号切换中回 `TUI_BRIDGE_NOT_READY`），核心自己再核对、拿锁、
//! 核对计划哈希；`data_recovery.apply` 要 `confirm: true`（分派前核对，没带就什么都不做）。
//! 两种宿主都接、都列能力。

use serde_json::Value;

use super::manage::{bad_param, host_error, require_confirm, scope_token, to_json, unsupported};
use super::mobile::keys::BUSY;
use super::protocol::account_data::{capabilities as caps, fields, methods};
use super::protocol::{codes, required_str, BridgeError, BridgeResult};
use super::text::localized;
use crate::commands::data_recovery::{self as recovery, RecoveryMergeOptions};
use crate::commands::error::CommandResult;
use crate::host::context::HostContext;
use crate::state::AppState;

/// 归这里分派的方法名前缀。
const METHOD_PREFIX: &str = "data_recovery.";

/// `data_recovery.inspect` 不带 `options` 时的范围：四项全开（同图形版「数据找回」的默认勾选）。
const DEFAULT_OPTIONS: RecoveryMergeOptions = RecoveryMergeOptions {
    conversations: true,
    skills: true,
    tasks: true,
    comprehensive: true,
};

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    method.starts_with(METHOD_PREFIX)
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（两种宿主都列）。
pub(super) fn capabilities() -> [&'static str; 1] {
    [caps::DATA_RECOVERY]
}

/// 分派前的纯校验：`data_recovery.apply` 没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) fn precheck(method: &str, params: &Value) -> Result<(), BridgeError> {
    if method == methods::RECOVERY_APPLY {
        require_confirm(params)?;
    }
    Ok(())
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    precheck(method, params)?;
    let (ctx, state) = host()?;
    match method {
        methods::RECOVERY_SCAN => done(recovery::list_sources(ctx).await),
        methods::RECOVERY_INSPECT => {
            let source_root = required_str(params, fields::ID)?.to_owned();
            let options = inspect_options(params)?;
            let token = scope_token(state)?;
            done(recovery::inspect(ctx, source_root, options, Some(token)).await)
        }
        methods::RECOVERY_APPROVE => {
            let (session_id, plan_hash) = session_ref(params)?;
            let token = scope_token(state)?;
            done(recovery::approve(ctx, session_id, plan_hash, Some(token)).await)
        }
        methods::RECOVERY_APPLY => {
            let (session_id, plan_hash) = session_ref(params)?;
            let token = scope_token(state)?;
            done(recovery::apply(ctx, session_id, plan_hash, Some(token)).await)
        }
        other => Err(unsupported(other)),
    }
}

/// 宿主上下文与 `AppState`；还没就绪（只在启动早期）时回 `TUI_BRIDGE_NOT_READY`。
/// `reset_data.rs` 共用。
pub(super) fn host() -> Result<(&'static HostContext, &'static AppState), BridgeError> {
    let not_ready = || localized(codes::NOT_READY, BUSY, &[]);
    let ctx = crate::host::context().map_err(|_| not_ready())?;
    let state = ctx.try_state().ok_or_else(not_ready)?;
    Ok((ctx, state))
}

/// `options`：不给（或 `null`）时四项全开；给了就按图形版的 `RecoveryMergeOptions` 解析。
pub(super) fn inspect_options(params: &Value) -> Result<RecoveryMergeOptions, BridgeError> {
    match params.get(fields::OPTIONS) {
        None | Some(Value::Null) => Ok(DEFAULT_OPTIONS),
        Some(value) => {
            serde_json::from_value(value.clone()).map_err(|_| bad_param(fields::OPTIONS))
        }
    }
}

/// approve / apply 的 `{id, plan_hash}`：`id` 是 `sessionId`，`plan_hash` 是 inspect 回的 `planHash`。
fn session_ref(params: &Value) -> Result<(String, String), BridgeError> {
    let session_id = required_str(params, fields::ID)?.to_owned();
    let plan_hash = required_str(params, fields::PLAN_HASH)?.to_owned();
    Ok((session_id, plan_hash))
}

fn done<T: serde::Serialize>(result: CommandResult<T>) -> BridgeResult {
    result.map(|value| to_json(&value)).map_err(host_error)
}

#[cfg(test)]
#[path = "data_recovery_tests.rs"]
mod tests;
