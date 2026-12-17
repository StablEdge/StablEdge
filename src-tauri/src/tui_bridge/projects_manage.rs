//! 项目管理（N3）：改名、置顶、归档 / 恢复、删除、侧栏排序、重定位（预览 → 确认）。
//!
//! 主体同图形版：`workspace_core::manage` / `relocate`，删除走 `workspace_host`（手机随行共用）。删除只移除
//! StablEdge 里的记录和名下对话，本机目录保留；两步确认，第二步还要照抄项目名，删的是终端当前所在的项目时拒绝。

use serde_json::{json, Value};

use super::names::{codes, kinds};
use super::{
    changed, check_confirm_text, confirm_card, confirmed, ok_empty, params, service_error,
    string_list, text_keys,
};
use crate::commands::workspace_core::{manage, relocate, ws_err};
use crate::commands::workspace_host;
use crate::storage::db::WorkspaceRow;
use crate::storage::workspace_reconcile::{WorkspaceReconcileApplyRequest, WorkspaceReconcilePlan};
use crate::tui_bridge::manage::{bad_param, required_bool, to_json, write_guard};
use crate::tui_bridge::protocol::{
    codes as bridge_codes, optional_str, required_str, BridgeError, BridgeResult,
};
use crate::tui_bridge::text::{keys, localized};
use crate::tui_bridge::threads::notify_thread;

const PARAM_NAME: &str = "name";
const PARAM_PINNED: &str = "pinned";
const PARAM_ARCHIVED: &str = "archived";
const PARAM_UUIDS: &str = "uuids";
const PARAM_PATH: &str = "path";
const PARAM_PLAN: &str = "plan";
const PARAM_RESTORE_ARCHIVED: &str = "restore_archived";
const PARAM_CURRENT: &str = "current_workspace_uuid";
/// 确认卡附带的概要字段名。
const FIELD_WORKSPACE: &str = "workspace";
const FIELD_PLAN: &str = "plan";
const OP_RENAME: &str = "tui_workspace_rename";
const OP_PIN: &str = "tui_workspace_set_pinned";
const OP_ARCHIVE: &str = "tui_workspace_set_archived";
const OP_DELETE: &str = "tui_workspace_delete";
/// 删除前读名下对话、删完逐条清理对话这两步失败时报的步骤名（`WORKSPACE_OP_FAILED` 的「步骤: 原因」）。
const OP_DELETE_PLAN: &str = "delete.plan";
const OP_DELETE_THREADS: &str = "delete.threads";
const OP_ORDER: &str = "tui_workspace_set_order";
const OP_RELOCATE_PREVIEW: &str = "tui_workspace_relocate_preview";
const OP_RELOCATE: &str = "tui_workspace_relocate";

/// 当前账号库里的这个项目（每次重读）。
pub(super) fn find_project(uuid: &str) -> Result<WorkspaceRow, BridgeError> {
    let state = crate::host::app_state();
    crate::storage::workspace_ops::list_workspaces(&state.user_root())
        .map_err(|error| BridgeError::new(bridge_codes::NOT_FOUND, error))?
        .into_iter()
        .find(|row| row.uuid == uuid)
        .ok_or_else(|| {
            localized(
                bridge_codes::NOT_FOUND,
                keys::NO_SUCH_WORKSPACE,
                &[("name", uuid)],
            )
        })
}

pub(super) async fn rename(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let name = required_str(params, PARAM_NAME)?;
    find_project(uuid)?;
    let state = crate::host::app_state();
    {
        let _guard = write_guard(state, OP_RENAME).await?;
        manage::rename(state, uuid, name).map_err(service_error)?;
    }
    changed(kinds::WORKSPACES, Some(uuid));
    ok_empty()
}

pub(super) async fn pin(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let pinned = required_bool(params, PARAM_PINNED)?;
    find_project(uuid)?;
    let state = crate::host::app_state();
    {
        let _guard = write_guard(state, OP_PIN).await?;
        manage::set_pinned(state, uuid, pinned).map_err(service_error)?;
    }
    changed(kinds::WORKSPACES, Some(uuid));
    ok_empty()
}

pub(super) async fn archive(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let archived = required_bool(params, PARAM_ARCHIVED)?;
    let state = crate::host::app_state();
    let info = {
        let _guard = write_guard(state, OP_ARCHIVE).await?;
        manage::set_archived(state, uuid, archived)
            .await
            .map_err(service_error)?
    };
    changed(kinds::WORKSPACES, Some(uuid));
    Ok(to_json(&info))
}

/// 删除前确认卡的项目概要：名下对话数与「目录保留」。
pub(super) fn delete_summary(row: &WorkspaceRow, thread_count: usize) -> Value {
    json!({
        "uuid": row.uuid,
        "name": row.name,
        "path": row.path.to_string_lossy(),
        "kind": row.kind,
        "thread_count": thread_count,
        "keeps_directory": true,
    })
}

/// 终端当前所在的项目不能删。
pub(super) fn reject_in_use(params: &Value, uuid: &str) -> Result<(), BridgeError> {
    if optional_str(params, PARAM_CURRENT) != Some(uuid) {
        return Ok(());
    }
    Err(localized(
        codes::WORKSPACE_IN_USE,
        text_keys::WORKSPACE_IN_USE,
        &[],
    ))
}

pub(super) async fn delete(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    reject_in_use(params, uuid)?;
    let row = find_project(uuid)?;
    let state = crate::host::app_state();
    let thread_count =
        crate::storage::workspace_ops::workspace_delete_plan(&state.user_root(), uuid)
            .map_err(|error| service_error(ws_err(OP_DELETE_PLAN, error)))?
            .map_or(0, |plan| plan.thread_ids.len());
    if !confirmed(params) {
        let count = thread_count.to_string();
        return Err(confirm_card(
            text_keys::DELETE_CONFIRM,
            &[("name", &row.name), ("count", &count)],
            FIELD_WORKSPACE,
            delete_summary(&row, thread_count),
            Some(&row.name),
        ));
    }
    check_confirm_text(params, &row.name)?;
    let removed = {
        let _guard = write_guard(state, OP_DELETE).await?;
        workspace_host::delete_in_scope(state, uuid).await
    };
    let thread_ids = removed.map_err(|error| service_error(error.into()))?;
    // 同图形版前端：项目删了以后逐条删名下对话（停流、清理），再逐条通知侧栏与终端。
    let outcome = workspace_host::delete_project_threads(state, &thread_ids).await;
    for thread_id in &thread_ids {
        notify_thread(thread_id, false);
    }
    changed(kinds::WORKSPACES, Some(uuid));
    if let Err(message) = outcome {
        return Err(service_error(ws_err(OP_DELETE_THREADS, message)));
    }
    Ok(json!({ "deleted": true, "uuid": uuid, "thread_count": thread_ids.len() }))
}

pub(super) async fn order(params: &Value) -> BridgeResult {
    let uuids = string_list(params, PARAM_UUIDS)?;
    let state = crate::host::app_state();
    {
        let _guard = write_guard(state, OP_ORDER).await?;
        manage::set_order(state, &uuids).map_err(service_error)?;
    }
    changed(kinds::WORKSPACES, None);
    ok_empty()
}

pub(super) async fn relocate_preview(params: &Value) -> BridgeResult {
    let uuid = required_str(params, params::UUID)?;
    let path = crate::tui_bridge::workspace::absolute(required_str(params, PARAM_PATH)?)?;
    let state = crate::host::app_state();
    let plan = {
        let _guard = write_guard(state, OP_RELOCATE_PREVIEW).await?;
        relocate::preview(state, uuid, path)
            .await
            .map_err(service_error)?
    };
    Ok(json!({ "plan": to_json(&plan) }))
}

pub(super) async fn relocate(params: &Value) -> BridgeResult {
    let plan_value = params
        .get(PARAM_PLAN)
        .cloned()
        .ok_or_else(|| bad_param(PARAM_PLAN))?;
    let plan: WorkspaceReconcilePlan =
        serde_json::from_value(plan_value.clone()).map_err(|_| bad_param(PARAM_PLAN))?;
    if !confirmed(params) {
        return Err(confirm_card(
            text_keys::RELOCATE_CONFIRM,
            &[("path", &plan.canonical_path)],
            FIELD_PLAN,
            plan_value,
            None,
        ));
    }
    let restore_archived = params
        .get(PARAM_RESTORE_ARCHIVED)
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let request = WorkspaceReconcileApplyRequest {
        plan,
        confirmed: true,
        restore_archived,
    };
    let state = crate::host::app_state();
    let result = {
        let _guard = write_guard(state, OP_RELOCATE).await?;
        relocate::confirm(state, request)
            .await
            .map_err(service_error)?
    };
    for thread_id in &result.rebound_thread_ids {
        notify_thread(thread_id, false);
    }
    changed(kinds::WORKSPACES, Some(&result.workspace_uuid));
    Ok(to_json(&result))
}
