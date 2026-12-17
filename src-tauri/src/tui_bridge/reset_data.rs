//! 纯终端重置当前账号数据（方案 C 支5b，N17）：`account.reset_data.preview` / `.run`，常量在
//! `protocol::account_data`。
//!
//! 只有纯终端宿主接、也只有它列能力；图形版回 `TUI_BRIDGE_UNSUPPORTED`（在设置页里重置）。
//! 命令体和图形版共用 `commands::storage_reset_core`；纯终端没有内嵌浏览器视图，停机时传
//! `NoEmbeddedViews`。
//!
//! 二次确认两层：`run` 要 `confirm: true`（分派前核对，没带就什么都不做），且 `confirm_phrase`
//! 要与预览给的一致——当前账号名（取不到账号名时是固定短语 `CONFIRM_PHRASE`），不一致回
//! `STORAGE_RESET_CONFIRM_REJECTED`。桥核对完再把固定短语交给核心，核心照旧比对短语、核对计划哈希。

use serde_json::{json, Value};

use super::data_recovery::host;
use super::manage::{host_error, require_confirm, scope_token, to_json, unsupported};
use super::protocol::account_data::{capabilities as caps, fields, methods};
use super::protocol::{codes, required_str, BridgeError, BridgeResult};
use super::text::localized;
use crate::commands::storage_reset::{codes as reset_codes, CONFIRM_PHRASE};
use crate::commands::storage_reset_core::{self as core, NoEmbeddedViews, ResetRequest};
use crate::state::AppState;

/// 本族的方法（精确匹配：`account.` 下别的方法不归这里）。
const METHODS: [&str; 2] = [methods::RESET_PREVIEW, methods::RESET_RUN];

/// 本族自己的文案键（不往 `text.rs` 里加）。
pub(super) mod text_keys {
    pub const GUI_UNSUPPORTED: &str = "tui:bridge.resetData.guiUnsupported";
    pub const PHRASE_MISMATCH: &str = "tui:bridge.resetData.phraseMismatch";
}

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    METHODS.contains(&method)
}

/// `hello.host.capabilities` 里的 `account.reset_data`：只有纯终端宿主列。
pub(super) fn capability() -> Option<&'static str> {
    crate::host::role::is_terminal_host().then_some(caps::RESET_DATA)
}

/// 分派前的纯校验：图形版一律不接；`run` 没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) fn precheck(
    method: &str,
    params: &Value,
    terminal_host: bool,
) -> Result<(), BridgeError> {
    if !terminal_host {
        return Err(localized(
            codes::UNSUPPORTED,
            text_keys::GUI_UNSUPPORTED,
            &[],
        ));
    }
    if method == methods::RESET_RUN {
        require_confirm(params)?;
    }
    Ok(())
}

/// 用户输入的确认短语与预览给的不一致（去掉首尾空白后逐字比）。
pub(super) fn check_phrase(typed: &str, expected: &str) -> Result<(), BridgeError> {
    if typed.trim() == expected {
        return Ok(());
    }
    Err(localized(
        reset_codes::RESET_CONFIRM_REJECTED,
        text_keys::PHRASE_MISMATCH,
        &[],
    ))
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    precheck(method, params, crate::host::role::is_terminal_host())?;
    let (ctx, state) = host()?;
    match method {
        methods::RESET_PREVIEW => {
            let token = scope_token(state)?;
            let plan = core::preview(ctx, token).await.map_err(host_error)?;
            let phrase = confirm_phrase(state).await;
            Ok(json!({ fields::PLAN: to_json(&plan), fields::CONFIRM_PHRASE: phrase }))
        }
        methods::RESET_RUN => {
            let plan_hash = required_str(params, fields::PLAN_HASH)?.to_owned();
            let typed = required_str(params, fields::CONFIRM_PHRASE)?;
            check_phrase(typed, &confirm_phrase(state).await)?;
            let request = ResetRequest {
                confirm_phrase: CONFIRM_PHRASE.to_owned(),
                expected_plan_hash: plan_hash,
                scope_token: scope_token(state)?,
            };
            core::run(ctx, &NoEmbeddedViews, request)
                .await
                .map(|report| to_json(&report))
                .map_err(host_error)
        }
        other => Err(unsupported(other)),
    }
}

/// 要用户照着输入的确认短语：当前登录的账号名；没登录或取不到时用固定短语。
async fn confirm_phrase(state: &AppState) -> String {
    state
        .credential_broker
        .snapshot()
        .await
        .and_then(|snapshot| snapshot.username)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| CONFIRM_PHRASE.to_owned())
}

#[cfg(test)]
#[path = "reset_data_tests.rs"]
mod tests;
