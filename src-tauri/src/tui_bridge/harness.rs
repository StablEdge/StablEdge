//! Complex（harness）方案：查当前未完成的方案、放弃它。终端版的「继续 / 放弃」卡用。
//!
//! 和图形版走同一条路：sidecar 的 harness 存储是唯一权威，宿主经图形版调 sidecar 用的同一个代发命令
//! `sidecar_json_request`（同一条私有管道，带 scope 自愈）转一次，不另存状态。图形版和终端同时操作
//! 同一份方案时，修订号对不上的那一方拿到 `HARNESS_STALE`，刷新后再决定。续跑不在这里：走 `turn.send`
//! 带 `harness_resume`（见 `mode.rs`）。整形规则见 [`super::harness_shape`]。

use serde_json::{json, Value};

use super::harness_shape::{
    abandon_body, classify, project, sidecar_paths, stored_plan, SidecarReply,
};
use super::protocol::{codes, required_str, BridgeError, BridgeResult};
use super::text::localized;
use super::threads::validate_thread_id;
use crate::commands::sidecar::{
    sidecar_json_request_inner, SidecarJsonRequest, SidecarProxyHeader,
};
use crate::commands::storage::tui_threads;

const METHOD_GET: &str = "GET";
const METHOD_POST: &str = "POST";
const HEADER_CONTENT_TYPE: &str = "content-type";
const MIME_JSON: &str = "application/json";

/// 提示文案的键（`src/i18n/locales/<lang>/tui.json` 的 `harness` 组），渲染见 `tui_bridge::text`。
pub(super) mod keys {
    pub const STALE: &str = "tui:harness.stale";
    pub const NOT_FOUND: &str = "tui:harness.notFound";
    /// `{{status}}`：sidecar 回的 HTTP 状态码。
    pub const FAILED: &str = "tui:harness.failed";
    /// `{{name}}`：格式不对的参数名（复用会话模式那条）。
    pub const BAD_PARAM: &str = "tui:mode.badParam";
}

async fn call(
    method: &str,
    path: String,
    body: Option<String>,
) -> Result<SidecarReply, BridgeError> {
    let headers = match body {
        Some(_) => vec![SidecarProxyHeader {
            name: HEADER_CONTENT_TYPE.to_owned(),
            value: MIME_JSON.to_owned(),
        }],
        None => Vec::new(),
    };
    let request = SidecarJsonRequest {
        method: method.to_owned(),
        path,
        body,
        headers,
    };
    let response = sidecar_json_request_inner(crate::host::app_state(), request).await?;
    Ok(classify(response.status, &response.body))
}

fn failed(status: u16) -> BridgeError {
    let status = status.to_string();
    localized(codes::HARNESS_FAILED, keys::FAILED, &[("status", &status)])
}

/// sidecar 快照整形，标题和步骤取对话里落盘的方案段（读不到段就只缺这两项）。
async fn shaped(thread_id: &str, snapshot: &Value) -> Value {
    let plan_id = snapshot
        .get("plan_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let segments = tui_threads::load_plan_segments(crate::host::app_state(), thread_id)
        .await
        .unwrap_or_default();
    project(snapshot, stored_plan(&segments, plan_id)).unwrap_or(Value::Null)
}

/// `harness.active {thread_id}` → `{harness}`：没有未完成的方案（或 sidecar 关了续跑）为 `null`。
pub(super) async fn active(params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, "thread_id")?)?;
    let path = format!("{}{thread_id}", sidecar_paths::ACTIVE_PREFIX);
    let snapshot = match call(METHOD_GET, path, None).await? {
        SidecarReply::Data(data) => data,
        SidecarReply::NotFound => Value::Null,
        SidecarReply::Stale => return Err(localized(codes::HARNESS_STALE, keys::STALE, &[])),
        SidecarReply::Failed(status) => return Err(failed(status)),
    };
    if snapshot.is_null() {
        return Ok(json!({ "harness": Value::Null }));
    }
    Ok(json!({ "harness": shaped(thread_id, &snapshot).await }))
}

/// `harness.abandon {thread_id, harness_id, revision}` → `{harness}`（放弃后的权威状态，`lifecycle` 为 `abandoned`）。
pub(super) async fn abandon(params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, "thread_id")?)?;
    let harness_id = required_str(params, "harness_id")?;
    let revision = params
        .get("revision")
        .and_then(Value::as_u64)
        .filter(|r| *r >= 1)
        .ok_or_else(|| localized(codes::BAD_REQUEST, keys::BAD_PARAM, &[("name", "revision")]))?;
    let body = abandon_body(thread_id, harness_id, revision);
    match call(METHOD_POST, sidecar_paths::ABANDON.to_owned(), Some(body)).await? {
        SidecarReply::Data(data) => Ok(json!({ "harness": shaped(thread_id, &data).await })),
        SidecarReply::Stale => Err(localized(codes::HARNESS_STALE, keys::STALE, &[])),
        SidecarReply::NotFound => Err(localized(codes::NOT_FOUND, keys::NOT_FOUND, &[])),
        SidecarReply::Failed(status) => Err(failed(status)),
    }
}
