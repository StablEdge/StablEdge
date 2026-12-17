//! 接单设置：`intake.*`。调 [`crate::commands::issue_intake_core`]，和图形版设置页同一套逻辑。
//! 接单的处理面（接入、拒绝、回执、回写）不在这里，归 C9 指引；外部任务来源 `ext_source.*` 在
//! `ext_source`（只属于团队版）。
//!
//! 来源一律按 id 透传，桥里不认具体来源：哪些来源可用、各自的开关字段由服务层决定。

use serde_json::Value;

use super::common::{bad_param, done, host_error, names, parse, scope_token, to_json};
use crate::commands::issue_intake_core as core;
use crate::issues::intake::settings::IntakeSettings;
use crate::issues::intake::types::IntakeSource;
use crate::state::AppState;
use crate::tui_bridge::protocol::sync::methods;
use crate::tui_bridge::protocol::BridgeResult;

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::INTAKE_SETTINGS_GET => settings_get(state).await,
        methods::INTAKE_SETTINGS_SAVE => settings_save(state, params).await,
        methods::INTAKE_CHECK => check(state, params).await,
        methods::INTAKE_POLL_NOW => poll_now(state),
        other => Err(super::super::unsupported(other)),
    }
}

async fn settings_get(state: &AppState) -> BridgeResult {
    let view = core::settings_get(state).await.map_err(host_error)?;
    Ok(to_json(&view))
}

/// 参数就是 `IntakeSettings` 本身（camelCase，同图形版）。
async fn settings_save(state: &AppState, params: &Value) -> BridgeResult {
    let settings: IntakeSettings = parse(params, names::PARAMS)?;
    let token = scope_token(state)?;
    let view = core::settings_save(state, &token, settings)
        .await
        .map_err(host_error)?;
    Ok(to_json(&view))
}

async fn check(state: &AppState, params: &Value) -> BridgeResult {
    let raw = params
        .get(names::SOURCE)
        .ok_or_else(|| bad_param(names::SOURCE))?;
    let source: IntakeSource = parse(raw, names::SOURCE)?;
    let token = scope_token(state)?;
    let result = core::check(state, &token, source)
        .await
        .map_err(host_error)?;
    Ok(to_json(&result))
}

/// 不写库，但要求账号就绪（切换账号途中不触发拉取）。
fn poll_now(state: &AppState) -> BridgeResult {
    scope_token(state)?;
    core::poll_now();
    Ok(done())
}
