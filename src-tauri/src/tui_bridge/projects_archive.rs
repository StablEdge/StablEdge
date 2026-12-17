//! 已归档对话（N4）：`threads.archived.list`、`threads.archive`（归档 / 恢复）、`threads.purge`（彻底删除）。
//!
//! 主体是图形版同一份 `thread_archive_core`；列表的过滤与「恢复后仍看不到」同图形版设置页
//! （`archivedThreadsModel.ts` 的 `buildArchivedThreads` / `restoreStillHidden`）。彻底删除两步确认，第二步还要照抄
//! 确认卡里的 `confirm_text`。

use std::collections::HashMap;

use serde_json::{json, Value};

use super::names::kinds;
use super::{
    changed, check_confirm_text, confirm_card, confirmed, limit_param, params, service_error,
    string_list, text_keys,
};
use crate::commands::archive_core::{not_found_err, purge_precheck};
use crate::commands::storage::{thread_archive_core, thread_manage, ThreadInfo};
use crate::storage::db::WorkspaceRow;
use crate::tui_bridge::manage::{required_bool, write_guard};
use crate::tui_bridge::protocol::{required_str, BridgeResult};
use crate::tui_bridge::threads::{notify_thread, validate_thread_id};

const PARAM_THREAD_ID: &str = "thread_id";
const PARAM_THREAD_IDS: &str = "thread_ids";
const PARAM_ARCHIVED: &str = "archived";
/// 确认卡附带的对话概要字段名。
const FIELD_THREAD: &str = "thread";
/// 列表默认条数与上限。
const DEFAULT_LIST_LIMIT: usize = 50;
const MAX_LIST_LIMIT: usize = 500;
/// 标题为空时确认文字取 id 去掉这个前缀后的前几位。
const THREAD_ID_PREFIX: &str = "thread-";
const UNTITLED_CONFIRM_CHARS: usize = 8;
const OP_SET_ARCHIVED: &str = "tui_thread_set_archived";
const OP_PURGE: &str = "tui_thread_purge";

/// 彻底删除时要照抄的文字：对话标题；标题为空时是 id 去掉 `thread-` 后的前 8 位。
pub(super) fn purge_confirm_text(info: &ThreadInfo) -> String {
    let title = info.title.trim();
    if !title.is_empty() {
        return title.to_owned();
    }
    let id = info.id.strip_prefix(THREAD_ID_PREFIX).unwrap_or(&info.id);
    id.chars().take(UNTITLED_CONFIRM_CHARS).collect()
}

/// 一条已归档对话的线上形状；`project` 是它所属的项目（全局对话或项目已删时为 `None`）。
pub(super) fn archived_item(info: &ThreadInfo, project: Option<&WorkspaceRow>) -> Value {
    json!({
        "id": info.id,
        "title": info.title,
        "archived_at": info.archived_at,
        "updated_at": info.updated_at,
        "msg_count": info.msg_count,
        "workspace_uuid": info.workspace_uuid,
        "project_name": project.map(|row| row.name.as_str()),
        "restore_still_hidden": project.is_some_and(|row| row.archived_at.is_some()),
    })
}

/// 同图形版的过滤：`needle` 已转小写；标题或所属项目名包含它就留下。
pub(super) fn matches(info: &ThreadInfo, project: Option<&WorkspaceRow>, needle: &str) -> bool {
    needle.is_empty()
        || info.title.to_lowercase().contains(needle)
        || project.is_some_and(|row| row.name.to_lowercase().contains(needle))
}

pub(super) async fn list(params: &Value) -> BridgeResult {
    let needle = params
        .get(params::QUERY)
        .and_then(Value::as_str)
        .map(|q| q.trim().to_lowercase())
        .unwrap_or_default();
    let limit = limit_param(params, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    let state = crate::host::app_state();
    let threads = thread_archive_core::list_archived(state, usize::MAX)
        .await
        .map_err(service_error)?;
    // 项目表读不出来时照常列，只是没有项目名（同图形版项目还没加载时）。
    let projects: HashMap<String, WorkspaceRow> =
        crate::storage::workspace_ops::list_workspaces(&state.user_root())
            .unwrap_or_default()
            .into_iter()
            .map(|row| (row.uuid.clone(), row))
            .collect();
    let project_of = |info: &ThreadInfo| {
        info.workspace_uuid
            .as_deref()
            .and_then(|uuid| projects.get(uuid))
    };
    let matched: Vec<&ThreadInfo> = threads
        .iter()
        .filter(|info| matches(info, project_of(info), &needle))
        .collect();
    let more = matched.len() > limit;
    let items: Vec<Value> = matched
        .into_iter()
        .take(limit)
        .map(|info| archived_item(info, project_of(info)))
        .collect();
    Ok(json!({ "items": items, "more": more }))
}

pub(super) async fn set_archived(params: &Value) -> BridgeResult {
    let raw = string_list(params, PARAM_THREAD_IDS)?;
    let ids = raw
        .iter()
        .map(|id| validate_thread_id(id).map(str::to_owned))
        .collect::<Result<Vec<_>, _>>()?;
    let archived = required_bool(params, PARAM_ARCHIVED)?;
    let state = crate::host::app_state();
    let result = {
        let _guard = write_guard(state, OP_SET_ARCHIVED).await?;
        thread_archive_core::set_archived(state, ids, archived)
            .await
            .map_err(service_error)?
    };
    for id in &result.changed {
        notify_thread(id, false);
    }
    if !result.changed.is_empty() {
        changed(kinds::ARCHIVED_THREADS, None);
    }
    Ok(json!({ "changed": result.changed, "archived_at": result.archived_at }))
}

pub(super) async fn purge(params: &Value) -> BridgeResult {
    let id = validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?;
    let state = crate::host::app_state();
    let info = thread_manage::thread_info(state, id)
        .await
        .map_err(service_error)?
        .ok_or_else(|| service_error(not_found_err(id)))?;
    if info.archived_at.is_none() {
        purge_precheck(id, Some(None), false).map_err(service_error)?;
    }
    let expected = purge_confirm_text(&info);
    if !confirmed(params) {
        let summary =
            json!({ "id": info.id, "title": info.title, "archived_at": info.archived_at });
        return Err(confirm_card(
            text_keys::PURGE_CONFIRM,
            &[("title", &expected)],
            FIELD_THREAD,
            summary,
            Some(&expected),
        ));
    }
    check_confirm_text(params, &expected)?;
    {
        let _guard = write_guard(state, OP_PURGE).await?;
        thread_archive_core::purge(state, id)
            .await
            .map_err(service_error)?;
    }
    notify_thread(id, false);
    changed(kinds::ARCHIVED_THREADS, Some(id));
    Ok(json!({ "purged": true, "id": id }))
}
