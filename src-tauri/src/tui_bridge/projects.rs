//! 项目管理、已归档对话、全局搜索与 SSH 主机（方案 C 支 9a：N3 / N4 / N5 / C9-remote）。
//!
//! 业务全部复用图形版拆出的主体（不挂 gui），这里只取参数、做宿主侧确认、广播变化：
//!
//! | 方法族 | 主体 |
//! |---|---|
//! | `threads.search` | `commands::storage::thread_search_core`（[`search`]） |
//! | `threads.archive` / `threads.purge` / `threads.archived.list` | `commands::storage::thread_archive_core`（[`archive`]） |
//! | `workspaces.rename/pin/archive/order/delete` | `commands::workspace_core::manage`、`commands::workspace_host`（[`manage`]） |
//! | `workspaces.convert*` / `composite.*` / `members.*` | `commands::workspace_core::composite`（[`composite`]） |
//! | `workspaces.relocate*` | `commands::workspace_core::relocate`（[`manage`]） |
//! | `remote.*` / `workspaces.register_remote` | `commands::remote_core`、`workspace_core::remote_register`（[`remote`]） |
//!
//! 写操作先签当前账号的作用域令牌再拿写守卫（`manage::write_guard`）；要走网络的（远程项目登记、信任指纹）只核
//! 作用域不持锁（`manage::check_scope`）。终端没有窗口，图形版登记窗口的那一步不做。线上常量在 [`names`]。

use serde_json::{json, Value};

use super::manage::{bad_param, host_error};
use super::protocol::{BridgeError, BridgeResult};
use super::text::localized;
use crate::commands::error::SerializableError;

#[path = "protocol_projects.rs"]
pub(super) mod names;
use names::methods;

#[path = "projects_archive.rs"]
mod archive;
#[path = "projects_composite.rs"]
mod composite;
#[path = "projects_manage.rs"]
mod manage;
#[path = "projects_remote.rs"]
mod remote;
#[path = "projects_search.rs"]
mod search;

/// 本族的文案键（`tui.json` 的 `bridge.projects` 组）。
pub(super) mod text_keys {
    /// `{{title}}`：彻底删除已归档对话前的确认。
    pub const PURGE_CONFIRM: &str = "tui:bridge.projects.purgeConfirm";
    /// `{{name}}`、`{{count}}`：删除项目前的确认（对话一并删除、目录保留）。
    pub const DELETE_CONFIRM: &str = "tui:bridge.projects.deleteConfirm";
    /// `{{expected}}`：确认文字不一致。
    pub const CONFIRM_TEXT_MISMATCH: &str = "tui:bridge.projects.confirmTextMismatch";
    /// 要删的是终端当前所在的项目。
    pub const WORKSPACE_IN_USE: &str = "tui:bridge.projects.workspaceInUse";
    /// 搜索词为空。
    pub const SEARCH_QUERY_EMPTY: &str = "tui:bridge.projects.searchQueryEmpty";
    /// `{{name}}`、`{{count}}`：转联调组前的确认。
    pub const CONVERT_CONFIRM: &str = "tui:bridge.projects.convertConfirm";
    /// `{{path}}`：重定位前的确认。
    pub const RELOCATE_CONFIRM: &str = "tui:bridge.projects.relocateConfirm";
    /// `{{name}}`：删除 SSH 主机前的确认。
    pub const HOST_DELETE_CONFIRM: &str = "tui:bridge.projects.hostDeleteConfirm";
    /// 信任指纹时主机换了指纹。
    pub const FINGERPRINT_STALE: &str = "tui:bridge.projects.fingerprintStale";
}

/// 参数名。
pub(super) mod params {
    pub const CONFIRM: &str = "confirm";
    pub const CONFIRM_TEXT: &str = "confirm_text";
    pub const UUID: &str = "uuid";
    pub const LIMIT: &str = "limit";
    pub const QUERY: &str = "q";
}

/// 确认卡里要用户照抄的文字的字段名。
const FIELD_CONFIRM_TEXT: &str = "confirm_text";
/// 服务层错误的补充信息（`SerializableError.details`）并进错误对象时的字段名。
const FIELD_DETAILS: &str = "details";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    matches!(
        method,
        methods::THREADS_SEARCH
            | methods::THREADS_ARCHIVED_LIST
            | methods::THREADS_ARCHIVE
            | methods::THREADS_PURGE
            | methods::WORKSPACES_RENAME
            | methods::WORKSPACES_PIN
            | methods::WORKSPACES_ARCHIVE
            | methods::WORKSPACES_DELETE
            | methods::WORKSPACES_ORDER
            | methods::WORKSPACES_CONVERT_CANDIDATES
            | methods::WORKSPACES_CONVERT
            | methods::WORKSPACES_COMPOSITE_CREATE
            | methods::WORKSPACES_MEMBERS_LIST
            | methods::WORKSPACES_MEMBERS_SET
            | methods::WORKSPACES_RELOCATE_PREVIEW
            | methods::WORKSPACES_RELOCATE
            | methods::WORKSPACES_REGISTER_REMOTE
            | methods::REMOTE_HOSTS_LIST
            | methods::REMOTE_HOSTS_UPSERT
            | methods::REMOTE_HOSTS_DELETE
            | methods::REMOTE_HOSTS_TEST
            | methods::REMOTE_HOSTS_TRUST
            | methods::REMOTE_DIR_LIST
    )
}

/// 本族报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 5] {
    names::CAPABILITIES
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::THREADS_SEARCH => search::search(params).await,
        methods::THREADS_ARCHIVED_LIST => archive::list(params).await,
        methods::THREADS_ARCHIVE => archive::set_archived(params).await,
        methods::THREADS_PURGE => archive::purge(params).await,
        methods::WORKSPACES_RENAME => manage::rename(params).await,
        methods::WORKSPACES_PIN => manage::pin(params).await,
        methods::WORKSPACES_ARCHIVE => manage::archive(params).await,
        methods::WORKSPACES_DELETE => manage::delete(params).await,
        methods::WORKSPACES_ORDER => manage::order(params).await,
        methods::WORKSPACES_RELOCATE_PREVIEW => manage::relocate_preview(params).await,
        methods::WORKSPACES_RELOCATE => manage::relocate(params).await,
        methods::WORKSPACES_CONVERT_CANDIDATES => composite::candidates(params).await,
        methods::WORKSPACES_CONVERT => composite::convert(params).await,
        methods::WORKSPACES_COMPOSITE_CREATE => composite::create(params).await,
        methods::WORKSPACES_MEMBERS_LIST => composite::members(params).await,
        methods::WORKSPACES_MEMBERS_SET => composite::set_members(params).await,
        methods::WORKSPACES_REGISTER_REMOTE => remote::register(params).await,
        methods::REMOTE_HOSTS_LIST => remote::list().await,
        methods::REMOTE_HOSTS_UPSERT => remote::upsert(params).await,
        methods::REMOTE_HOSTS_DELETE => remote::delete(params).await,
        methods::REMOTE_HOSTS_TEST => remote::test(params).await,
        methods::REMOTE_HOSTS_TRUST => remote::trust(params).await,
        _ => remote::list_dir(params).await,
    }
}

/// 服务层错误原样透传，并带上它的 `details`（运行中的对话、冲突的项目等，客户端据此提示）。
fn service_error(error: SerializableError) -> BridgeError {
    let details = error
        .details
        .as_ref()
        .and_then(|details| serde_json::to_value(details).ok());
    let bridged = host_error(error);
    match details {
        Some(details) => bridged.with_field(FIELD_DETAILS, details),
        None => bridged,
    }
}

/// 带了 `confirm: true` 没有。
fn confirmed(params: &Value) -> bool {
    params.get(params::CONFIRM).and_then(Value::as_bool) == Some(true)
}

/// 没确认时的应答：什么都不做，附上确认卡要显示的概要（`field` → `summary`）；要照抄文字时另带 `confirm_text`。
fn confirm_card(
    prompt: &str,
    prompt_params: &[(&str, &str)],
    field: &str,
    summary: Value,
    confirm_text: Option<&str>,
) -> BridgeError {
    let card = localized(
        super::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED,
        prompt,
        prompt_params,
    )
    .with_field(field, summary);
    match confirm_text {
        Some(text) => card.with_field(FIELD_CONFIRM_TEXT, text),
        None => card,
    }
}

/// 照抄的确认文字对不对：去掉首尾空白后与 `expected` 一字不差。
fn check_confirm_text(params: &Value, expected: &str) -> Result<(), BridgeError> {
    let given = params
        .get(params::CONFIRM_TEXT)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if given == expected.trim() {
        return Ok(());
    }
    Err(localized(
        names::codes::CONFIRM_TEXT_MISMATCH,
        text_keys::CONFIRM_TEXT_MISMATCH,
        &[("expected", expected)],
    ))
}

/// 字符串数组参数（缺了或类型不对算参数不合法）。
fn string_list(params: &Value, name: &str) -> Result<Vec<String>, BridgeError> {
    let items = params
        .get(name)
        .and_then(Value::as_array)
        .ok_or_else(|| bad_param(name))?;
    items
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::to_owned)
                .ok_or_else(|| bad_param(name))
        })
        .collect()
}

/// `limit` 参数：正整数，截到 `max`；没给或不合法用 `default`。
fn limit_param(params: &Value, default: usize, max: usize) -> usize {
    params
        .get(params::LIMIT)
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n > 0)
        .unwrap_or(default)
        .min(max)
}

/// 写操作成功后广播 `manage_changed {kind, id?}`。
fn changed(kind: &str, id: Option<&str>) {
    super::manage::notify_changed(kind, id);
}

fn ok_empty() -> BridgeResult {
    Ok(json!({}))
}

#[cfg(test)]
#[path = "projects_tests.rs"]
mod tests;
