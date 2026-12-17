//! 纯终端子代理分支与报告存入项目（方案 C 支10a）：`subagent.branch.*`、`subagent.integration.apply`、
//! `subagent.report.save`，常量在 `protocol::subagent`。
//!
//! 只认这三个精确前缀，`subagent.` 下别的（沙箱用量、影子孤儿等）不归这里。命令体和图形版共用
//! `commands::subagent_branches_core` / `commands::subagent_report_core`；写操作照图形版拿账号写锁
//! （`manage::write_guard`），合并、丢弃、应用要 `confirm: true`（分派前核对，没带就什么都不做）。
//!
//! 分支变了的推送在 [`spawn_forwarder`]：宿主 `sandbox_branches_changed {thread_id}` → 广播
//! `subagent.branches_changed`。

use serde_json::Value;

use super::manage::{host_error, require_confirm, to_json, unsupported, write_guard};
use super::protocol::subagent::{capabilities as caps, events, fields, methods};
use super::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use super::{broadcast, host_feed};
use crate::commands::error::CommandResult;
use crate::commands::subagent_branches_core::{
    self as branches, IntegrationApplyInput, OP_APPLY, OP_DELETE, OP_MERGE,
};
use crate::commands::subagent_report_core::{self as report, OP_SAVE};
use crate::ipc::constants::events as host_events;

/// 归这里分派的方法名前缀。
const METHOD_PREFIXES: [&str; 3] = [
    "subagent.branch.",
    "subagent.integration.",
    "subagent.report.",
];

/// 破坏性操作：要 `confirm: true`。
const CONFIRM_METHODS: [&str; 3] = [
    methods::BRANCH_MERGE,
    methods::BRANCH_DELETE,
    methods::INTEGRATION_APPLY,
];

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    METHOD_PREFIXES
        .iter()
        .any(|prefix| method.starts_with(prefix))
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（两种宿主都列）。
pub(super) fn capabilities() -> [&'static str; 2] {
    caps::ALL
}

/// 分派前的纯校验：破坏性操作没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) fn precheck(method: &str, params: &Value) -> Result<(), BridgeError> {
    if CONFIRM_METHODS.contains(&method) {
        require_confirm(params)?;
    }
    Ok(())
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    precheck(method, params)?;
    let state = crate::host::app_state();
    let thread_id = required_str(params, fields::THREAD_ID)?;
    match method {
        methods::BRANCH_LIST => done(branches::list(state, thread_id).await),
        methods::BRANCH_DIFF => {
            let name = required_str(params, fields::NAME)?;
            done(branches::diff(state, thread_id, name).await)
        }
        methods::BRANCH_MERGE => {
            let name = required_str(params, fields::NAME)?;
            let strategy = optional_str(params, fields::STRATEGY).map(str::to_owned);
            let _guard = write_guard(state, OP_MERGE).await?;
            done(branches::merge(state, thread_id, name, strategy).await)
        }
        methods::BRANCH_DELETE => {
            let name = required_str(params, fields::NAME)?;
            let _guard = write_guard(state, OP_DELETE).await?;
            done(branches::delete(state, thread_id, name).await)
        }
        methods::INTEGRATION_APPLY => {
            let input = apply_input(params);
            let _guard = write_guard(state, OP_APPLY).await?;
            done(branches::integration_apply(state, thread_id, input).await)
        }
        methods::REPORT_SAVE => {
            let worker_id = required_str(params, fields::WORKER_ID)?;
            // 标题可以空：宿主用 `report` 兜底（同图形版）。
            let title = params
                .get(fields::TITLE)
                .and_then(Value::as_str)
                .unwrap_or_default();
            let _guard = write_guard(state, OP_SAVE).await?;
            done(report::save(state, thread_id, worker_id, title).await)
        }
        other => Err(unsupported(other)),
    }
}

/// `subagent.integration.apply` 的选项（同图形版命令的平铺参数）。
pub(super) fn apply_input(params: &Value) -> IntegrationApplyInput {
    IntegrationApplyInput {
        target_branch_override: params
            .get(fields::TARGET_BRANCH_OVERRIDE)
            .and_then(Value::as_bool)
            .unwrap_or_default(),
        target_root: optional_str(params, fields::TARGET_ROOT).map(str::to_owned),
        repo_key: optional_str(params, fields::REPO_KEY).map(str::to_owned),
    }
}

fn done<T: serde::Serialize>(result: CommandResult<T>) -> BridgeResult {
    result.map(|value| to_json(&value)).map_err(host_error)
}

/// 起桥时挂一次：宿主 `sandbox_branches_changed` → 广播 `subagent.branches_changed`（载荷原样）。
pub(super) fn spawn_forwarder() {
    host_feed::forward(
        host_events::SANDBOX_BRANCHES_CHANGED,
        |payload| {
            if broadcast::has_subscribers() {
                broadcast::publish(events::BRANCHES_CHANGED, payload);
            }
        },
        |_| {},
    );
}

#[cfg(test)]
#[path = "subagent_branches_tests.rs"]
mod tests;
