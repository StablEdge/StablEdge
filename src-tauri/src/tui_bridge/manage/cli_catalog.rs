//! `cli.catalog.*`（能力 `cli.catalog`，方案 C 支10b）：推荐目录列表、安装计划、一键安装。
//! 常量在 `protocol::cli_catalog`；业务在 `crate::cli::catalog`（图形版能力页「推荐」区的命令调
//! 同一批函数）。
//!
//! 和图形版一样：安装是用户确认后才调（不签 Agent 审批票据），账号写锁拿住整个安装
//! （同 `cli_catalog_install`，防止把 A 账号的登记写进 B 账号的目录）。终端多一道：
//! 安装必须带确认时看到的 `plan_hash`，宿主重算对不上就不装。

use serde_json::{json, Value};

use super::super::capabilities_shape::kinds;
use super::super::protocol::cli_catalog::{codes, fields, keys, methods};
use super::super::protocol::{required_str, BridgeError, BridgeResult};
use super::super::text::localized;
use super::{host_error, notify_changed, require_confirm, to_json, unsupported, write_guard};
use crate::cli::catalog::types::{CliCatalogKind, CliCatalogPlanView};
use crate::cli::catalog::{install, preset_summary, view};
use crate::state::AppState;

/// 归这里分派的方法名前缀（在 `cli.` 之内）。
pub(super) const PREFIX: &str = "cli.catalog.";

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_INSTALL: &str = "tui_cli_catalog_install";

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::LIST => list(state),
        methods::PLAN => plan(state, params),
        methods::INSTALL => install_checked(state, params).await,
        other => Err(unsupported(other)),
    }
}

fn list(state: &AppState) -> BridgeResult {
    let views = view::list(&state.user_root()).map_err(host_error)?;
    let entries: Vec<Value> = views
        .iter()
        .filter(|v| v.kind == CliCatalogKind::Cli)
        .map(|v| {
            let mut item = to_json(v);
            let summary = v
                .bin
                .as_deref()
                .and_then(preset_summary)
                .unwrap_or_default();
            item[fields::SUMMARY] = Value::from(summary);
            item
        })
        .collect();
    Ok(json!({ fields::ENTRIES: entries }))
}

/// `{plan, plan_hash}`：确认卡与 `PLAN_STALE` 共用的形状。
pub(super) fn plan_json(view: &CliCatalogPlanView, hash: &str) -> Value {
    json!({ fields::PLAN: to_json(view), fields::PLAN_HASH: hash })
}

fn plan(state: &AppState, params: &Value) -> BridgeResult {
    let id = required_str(params, fields::ID)?;
    let (view, hash) = install::plan_with_hash_by_id(&state.user_root(), id).map_err(host_error)?;
    Ok(plan_json(&view, &hash))
}

/// 计划变了：回新计划让客户端重新确认。
fn plan_stale(view: &CliCatalogPlanView, hash: &str) -> BridgeError {
    localized(codes::PLAN_STALE, keys::PLAN_STALE, &[])
        .with_field(fields::PLAN, to_json(view))
        .with_field(fields::PLAN_HASH, hash)
}

/// 分派前的纯校验：没带 `confirm: true` 或 `plan_hash` 时直接回错。
pub(super) fn precheck(params: &Value) -> Result<(), BridgeError> {
    require_confirm(params)?;
    required_str(params, fields::PLAN_HASH).map(|_| ())
}

async fn install_checked(state: &AppState, params: &Value) -> BridgeResult {
    precheck(params)?;
    let id = required_str(params, fields::ID)?;
    let expected = required_str(params, fields::PLAN_HASH)?;
    let user_root = state.user_root();
    let (view, hash) = install::plan_with_hash_by_id(&user_root, id).map_err(host_error)?;
    if hash != expected {
        return Err(plan_stale(&view, &hash));
    }
    let result = {
        let _guard = write_guard(state, OP_INSTALL).await?;
        install::install_by_id(&user_root, id)
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::CLI, Some(&result.entry.name));
    tracing::info!(target: super::super::LOG_TARGET, catalog_id = id, installed = result.installed, "tui cli catalog install");
    Ok(to_json(&result))
}

#[cfg(test)]
#[path = "cli_catalog_tests.rs"]
mod tests;
