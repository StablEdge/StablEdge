//! Office 文档（支2b，终端命令 `/doc`）：版本列表与恢复、检查文档、读表格区域、表格只读查询、用外部程序打开。
//!
//! 业务全部复用图形版：版本与读写校验、检查、一次性查询在 `commands::office_core`，外部打开在
//! `commands::office_external`，读区域是 Agent 工具 `read_range` 同一份主体。这里只解析参数、做二次确认、
//! 把检查结果收成摘要（[`summary`]）。线上常量在 [`names`]（`protocol_office.rs`）。
//!
//! 写操作只有恢复版本：先要 `confirm: true`（同能力管理面），再过账号写保护（`manage::write_guard`）。

use serde_json::{json, Value};

use super::manage::{bad_param, host_error, require_confirm, to_json, write_guard};
use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::text::localized;
use crate::commands::office_core::{self, OfficeKind};
use crate::office_worker::xlsx_read_range::{read_range, OfficeXlsxReadRangeRequest};
use crate::office_worker::xlsx_session_types::XlsxQuery;

#[path = "protocol_office.rs"]
mod names;
use names::methods;

#[path = "office_summary.rs"]
mod summary;

/// 本模块的文案键（`tui.json` 的 `bridge` 组）。
pub(super) mod text_keys {
    /// `{{path}}`：不是 `.docx` / `.xlsx` / `.pptx`。
    pub const UNSUPPORTED_KIND: &str = "tui:bridge.doc.unsupportedKind";
}

const PARAM_PATH: &str = "path";
const PARAM_THREAD_ID: &str = "thread_id";
const PARAM_VERSION_ID: &str = "version_id";
const PARAM_RANGE: &str = "range";
const PARAM_SHEET: &str = "sheet";
const PARAM_QUERY: &str = "query";

/// 错误前缀与账号写保护用的操作名（同图形版命令名，前面加 `tui_`）。
const OP_LIST: &str = "tui_office_version_list";
const OP_RESTORE: &str = "tui_office_version_restore";
const OP_OPEN: &str = "tui_office_open_external";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    matches!(
        method,
        methods::OFFICE_VERSIONS_LIST
            | methods::OFFICE_VERSIONS_RESTORE
            | methods::OFFICE_INSPECT
            | methods::OFFICE_XLSX_READ_RANGE
            | methods::OFFICE_XLSX_QUERY
            | methods::OFFICE_OPEN_EXTERNAL
    )
}

/// 本模块报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 2] {
    names::CAPABILITIES
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::OFFICE_VERSIONS_LIST => versions(params).await,
        methods::OFFICE_VERSIONS_RESTORE => restore(params).await,
        methods::OFFICE_INSPECT => inspect(params).await,
        methods::OFFICE_XLSX_READ_RANGE => xlsx_read_range(params).await,
        methods::OFFICE_XLSX_QUERY => xlsx_query(params).await,
        _ => open_external(params).await,
    }
}

/// 可选的对话 id：空串当没给。
fn thread_param(params: &Value) -> Option<&str> {
    optional_str(params, PARAM_THREAD_ID).filter(|id| !id.trim().is_empty())
}

async fn versions(params: &Value) -> BridgeResult {
    let path = required_str(params, PARAM_PATH)?;
    let thread_id = thread_param(params);
    let state = crate::host::app_state();
    let items = office_core::versions(state, path, thread_id, OP_LIST)
        .await
        .map_err(host_error)?;
    Ok(json!({ "items": to_json(&items) }))
}

/// 参数齐了、确认了才碰宿主状态（单测据此不需要宿主就能核对拒绝路径）。
async fn restore(params: &Value) -> BridgeResult {
    let path = required_str(params, PARAM_PATH)?;
    let thread_id = required_str(params, PARAM_THREAD_ID)?;
    let version_id = required_str(params, PARAM_VERSION_ID)?;
    require_confirm(params)?;
    let state = crate::host::app_state();
    let _scope_guard = write_guard(state, OP_RESTORE).await?;
    let restored = office_core::restore(state, path, thread_id, version_id, OP_RESTORE)
        .await
        .map_err(host_error)?;
    Ok(to_json(&restored))
}

/// 按扩展名认文档种类；认不出回 `TUI_BRIDGE_BAD_REQUEST`。
fn kind_of(path: &str) -> Result<OfficeKind, BridgeError> {
    OfficeKind::of_path(path).ok_or_else(|| {
        localized(
            codes::BAD_REQUEST,
            text_keys::UNSUPPORTED_KIND,
            &[("path", path)],
        )
    })
}

async fn inspect(params: &Value) -> BridgeResult {
    let path = required_str(params, PARAM_PATH)?;
    let kind = kind_of(path)?;
    let state = crate::host::app_state();
    let inspected = office_core::inspect(state, kind, path, thread_param(params))
        .await
        .map_err(host_error)?;
    let mut out = summary::summarize(&inspected);
    out["kind"] = Value::from(kind.as_str());
    out["path"] = Value::from(path);
    Ok(out)
}

/// `read_range` 的请求：参数缺了或空了回 `TUI_BRIDGE_BAD_REQUEST`。
fn read_range_request(params: &Value) -> Result<OfficeXlsxReadRangeRequest, BridgeError> {
    let path = required_str(params, PARAM_PATH)?;
    let range = required_str(params, PARAM_RANGE)?;
    let sheet = optional_str(params, PARAM_SHEET).filter(|s| !s.trim().is_empty());
    Ok(OfficeXlsxReadRangeRequest {
        path: path.to_owned(),
        range: range.trim().to_owned(),
        sheet: sheet.map(str::to_owned),
        thread_id: thread_param(params).map(str::to_owned),
    })
}

async fn xlsx_read_range(params: &Value) -> BridgeResult {
    let request = read_range_request(params)?;
    let state = crate::host::app_state();
    let response = read_range(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        request,
    )
    .await
    .map_err(host_error)?;
    Ok(to_json(&response))
}

/// `query` 参数：编辑器会话查询的 JSON（`kind` 标签）；形状不对回 `TUI_BRIDGE_BAD_REQUEST`。
fn query_param(params: &Value) -> Result<XlsxQuery, BridgeError> {
    let raw = params
        .get(PARAM_QUERY)
        .ok_or_else(|| bad_param(PARAM_QUERY))?;
    serde_json::from_value(raw.clone()).map_err(|_| bad_param(PARAM_QUERY))
}

async fn xlsx_query(params: &Value) -> BridgeResult {
    let path = required_str(params, PARAM_PATH)?;
    if kind_of(path)? != OfficeKind::Xlsx {
        return Err(bad_param(PARAM_PATH));
    }
    let query = query_param(params)?;
    let state = crate::host::app_state();
    let (result, sheets) = office_core::xlsx_query_once(state, path, query)
        .await
        .map_err(host_error)?;
    Ok(json!({ "result": to_json(&result), "sheets": to_json(&sheets) }))
}

async fn open_external(params: &Value) -> BridgeResult {
    let path = required_str(params, PARAM_PATH)?;
    let state = crate::host::app_state();
    let app = crate::commands::office_external::open_external(state, path, OP_OPEN)
        .await
        .map_err(host_error)?;
    Ok(json!({ "opened": true, "app": to_json(&app) }))
}

#[cfg(test)]
#[path = "office_tests.rs"]
mod tests;
