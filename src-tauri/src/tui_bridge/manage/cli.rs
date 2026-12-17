//! `cli.*`（能力 `cli.manage`）：启停、重新检测、详情。业务在 `crate::cli::service`（图形版能力页
//! CLI 标签的命令调同一批函数）；`cli.login.*` 不归这里，先由授权分派认走。
//!
//! `cli.detail`（K3-A）现场跑一次版本探测，结果只回给终端、不落盘；子进程走 `cli::detect::run_probe`
//! （统一封装，隐藏窗口、超时即弃）。

use serde_json::{json, Value};

use super::super::capabilities_oauth::catalog_id_of;
use super::super::capabilities_shape::kinds;
use super::super::protocol::manage::methods;
use super::super::protocol::{optional_str, required_str, BridgeResult};
use super::{enabled_param, host_error, notify_changed, to_json, unsupported, views, write_guard};
use crate::cli::catalog::login::service as login;
use crate::cli::constants::{DETECT_TIMEOUT, VERSION_ARG};
use crate::cli::detect;
use crate::cli::events::catalog_changed;
use crate::cli::types::CliToolEntry;
use crate::security::redaction::redact_and_truncate;
use crate::state::AppState;

/// 归这里分派的方法名前缀。
pub(super) const PREFIX: &str = "cli.";

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_SET_ENABLED: &str = "tui_cli_set_enabled";
const OP_REDETECT: &str = "tui_cli_redetect";
const PARAM_NAME: &str = "name";
/// 探测输出：stdout 只留第一行，stderr 留最后几行、最多多少字。
const STDERR_TAIL_LINES: usize = 12;
const STDERR_TAIL_MAX_CHARS: usize = 1200;

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::CLI_SET_ENABLED => set_enabled(state, params).await,
        methods::CLI_REDETECT => redetect(state, params).await,
        methods::CLI_DETAIL => detail(state, params).await,
        m if m.starts_with(super::cli_catalog::PREFIX) => {
            super::cli_catalog::dispatch(state, m, params).await
        }
        other => Err(unsupported(other)),
    }
}

/// 一条登记 → 项视图：目录里有对应条目时标出能不能登录、有没有初始化步骤。
fn item(entry: &CliToolEntry) -> Value {
    let catalog = catalog_id_of(&entry.name, entry.catalog_id.as_deref());
    let login = catalog
        .as_deref()
        .is_some_and(|id| crate::cli::catalog::find_cli(id).is_ok());
    let setup = catalog.as_deref().is_some_and(login::has_setup);
    views::cli_item(&to_json(entry), login, setup)
}

/// 全部登记条目的项视图（`manage.list` 用）；取失败记日志、给空。
pub(super) async fn items(state: &AppState) -> Vec<Value> {
    match crate::commands::cli::cli_list_inner(state).await {
        Ok(entries) => entries.iter().map(item).collect(),
        Err(error) => {
            tracing::warn!(target: super::super::LOG_TARGET, code = %error.code, "manage cli list failed");
            Vec::new()
        }
    }
}

fn find<'a>(
    entries: &'a [CliToolEntry],
    name: &str,
) -> Result<&'a CliToolEntry, super::BridgeError> {
    entries
        .iter()
        .find(|entry| entry.name == name)
        .ok_or_else(|| host_error(crate::cli::codes::CliError::not_found(name)))
}

async fn set_enabled(state: &AppState, params: &Value) -> BridgeResult {
    let name = required_str(params, PARAM_NAME)?;
    let enabled = enabled_param(params)?;
    let entries = {
        let _guard = write_guard(state, OP_SET_ENABLED).await?;
        crate::cli::service::set_enabled(&state.user_root(), name, enabled, &catalog_changed)
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::CLI, Some(name));
    Ok(item(find(&entries, name)?))
}

/// 给了名字只测这一条、回这一项；没给测全部、回 `{items}`。检测会起子进程，但只在本机、有超时。
async fn redetect(state: &AppState, params: &Value) -> BridgeResult {
    let name = optional_str(params, PARAM_NAME);
    let entries = {
        let _guard = write_guard(state, OP_REDETECT).await?;
        crate::cli::service::redetect(&state.user_root(), name, &catalog_changed)
            .await
            .map_err(host_error)?
    };
    notify_changed(kinds::CLI, name);
    match name {
        Some(name) => Ok(item(find(&entries, name)?)),
        None => Ok(json!({ "items": entries.iter().map(item).collect::<Vec<_>>() })),
    }
}

/// stderr 的最后几行（解码、脱敏、截断）。
pub(super) fn stderr_tail(raw: &[u8]) -> String {
    let text = crate::process::output::decode_console_bytes(raw);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(STDERR_TAIL_LINES)..].join("\n");
    redact_and_truncate(tail, STDERR_TAIL_MAX_CHARS)
}

/// 现场探测一次（不写回登记表）。
async fn probe(state: &AppState, entry: &CliToolEntry) -> Value {
    let checked_at = chrono::Utc::now().timestamp_millis();
    if entry.npx_spec.is_some() {
        return json!({ "on_demand": true, "checked_at": checked_at });
    }
    let path_var = detect::search_path(&state.user_root());
    let Some(path) = detect::locate(&entry.name, entry.path.as_deref(), path_var.as_deref()) else {
        return json!({ "found": false, "checked_at": checked_at });
    };
    let mut view = json!({
        "found": true,
        "path": path.display().to_string(),
        "checked_at": checked_at,
    });
    match detect::run_probe(&path, &[VERSION_ARG], DETECT_TIMEOUT, path_var.as_deref()).await {
        Some(out) => {
            view["exit_code"] = json!(out.status.code());
            if let Some(head) = detect::first_line(&out.stdout) {
                view["stdout_head"] = Value::from(redact_and_truncate(head, STDERR_TAIL_MAX_CHARS));
            }
            let tail = stderr_tail(&out.stderr);
            if !tail.is_empty() {
                view["stderr_tail"] = Value::from(tail);
            }
        }
        // 起不来、IO 出错或超时（`run_probe` 不细分）。
        None => view["probe_failed"] = Value::Bool(true),
    }
    view
}

async fn detail(state: &AppState, params: &Value) -> BridgeResult {
    let name = required_str(params, PARAM_NAME)?;
    let entries = crate::commands::cli::cli_list_inner(state)
        .await
        .map_err(host_error)?;
    let entry = find(&entries, name)?;
    Ok(json!({ "item": item(entry), "probe": probe(state, entry).await }))
}
