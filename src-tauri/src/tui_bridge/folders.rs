//! 侧栏分组（Q-257 4a）的桥方法：`folders.list / create / update / delete / reorder` 与
//! `conversation.move`。
//!
//! 只做包装：读写都是 [`crate::folders_core`]，与图形版侧栏（`commands/folders.rs`）、手机随行
//! （`mobile/business/organize.rs`）同一份 user.db、同一套规则。写操作带当前账号的作用域令牌，
//! 账号切换中回 `TUI_BRIDGE_NOT_READY`。有实际改动时 core 发宿主事件 `folders_changed`，由
//! [`super::folder_sync`] 去抖后广播给所有终端（含本连接）。
//! 线上常量在 [`names`]（`protocol_folders.rs`）。

use serde::Serialize;
use serde_json::{json, Value};

use super::mobile::keys::BUSY;
use super::mode::keys::BAD_PARAM;
use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::text::{keys, localized};
use super::threads::validate_thread_id;
use crate::folders_core::constants::MAX_FOLDERS_PER_WORKSPACE;
use crate::folders_core::{self as ops, FolderCreate, FolderError, FolderPatch, Missing};
use crate::host::context::HostContext;
use crate::state::AccountScopeToken;

/// 线上常量；推送名另给 [`super::folder_sync`] 用。
#[path = "protocol_folders.rs"]
pub(super) mod names;
use names::methods;

/// 本模块的文案键（`tui.json`）。名字、上限、全局对话三条与终端 `/folders` 共用 `folders.error`
/// 组的文案，其余在 `bridge` 组。
pub(super) mod text_keys {
    /// 分组名是空的。
    pub const NAME_INVALID: &str = "tui:folders.error.name";
    /// `{{max}}`：每个项目的分组上限。
    pub const LIMIT: &str = "tui:folders.error.limit";
    /// 分组不在了（或不在这条对话所在的项目里）。
    pub const FOLDER_NOT_FOUND: &str = "tui:bridge.folderNotFound";
    /// 项目不在了。
    pub const PROJECT_NOT_FOUND: &str = "tui:bridge.folderProjectNotFound";
    /// 全局对话不能放进分组。
    pub const NOT_IN_PROJECT: &str = "tui:folders.error.notInProject";
    /// 重排的 id 对不上。
    pub const REORDER_MISMATCH: &str = "tui:bridge.folderReorderMismatch";
}

const PARAM_WORKSPACE_ID: &str = "workspace_id";
const PARAM_FOLDER_ID: &str = "folder_id";
const PARAM_THREAD_ID: &str = "thread_id";
const PARAM_NAME: &str = "name";
const PARAM_ICON: &str = "icon";
const PARAM_COLOR: &str = "color";
const PARAM_PINNED: &str = "pinned";
const PARAM_ORDERED_IDS: &str = "ordered_ids";
/// 应答里的字段名。
const FIELD_FOLDER: &str = "folder";
const FIELD_ID: &str = "id";
const FIELD_DELETED: &str = "deleted";
const FIELD_OK: &str = "ok";
/// 文案参数名。
const TEXT_MAX: &str = "max";
const TEXT_ERROR: &str = "error";
const TEXT_NAME: &str = "name";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    matches!(
        method,
        methods::FOLDERS_LIST
            | methods::FOLDERS_CREATE
            | methods::FOLDERS_UPDATE
            | methods::FOLDERS_DELETE
            | methods::FOLDERS_REORDER
            | methods::CONVERSATION_MOVE
    )
}

/// 本模块报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 1] {
    names::CAPABILITIES
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    let ctx = crate::host::context().map_err(|error| fail_of(FolderError::NotReady(error)))?;
    match method {
        methods::FOLDERS_LIST => list(ctx, params).await,
        methods::FOLDERS_CREATE => create(ctx, params).await,
        methods::FOLDERS_UPDATE => update(ctx, params).await,
        methods::FOLDERS_DELETE => delete(ctx, params).await,
        methods::FOLDERS_REORDER => reorder(ctx, params).await,
        _ => move_thread(ctx, params).await,
    }
}

/// core 的失败换成桥的错误（分组自己的码照搬 §94，其余落到桥的通用码）。
fn fail_of(error: FolderError) -> BridgeError {
    match error {
        FolderError::NameInvalid => {
            localized(names::codes::NAME_INVALID, text_keys::NAME_INVALID, &[])
        }
        FolderError::LimitExceeded => {
            let max = MAX_FOLDERS_PER_WORKSPACE.to_string();
            localized(
                names::codes::LIMIT_EXCEEDED,
                text_keys::LIMIT,
                &[(TEXT_MAX, &max)],
            )
        }
        FolderError::NotFound(Missing::Folder) => {
            localized(codes::NOT_FOUND, text_keys::FOLDER_NOT_FOUND, &[])
        }
        FolderError::NotFound(Missing::Workspace) => {
            localized(codes::NOT_FOUND, text_keys::PROJECT_NOT_FOUND, &[])
        }
        FolderError::NotFound(Missing::Thread) => localized(
            codes::NOT_FOUND,
            super::threads_manage::text_keys::THREAD_NOT_FOUND,
            &[],
        ),
        FolderError::ThreadNotInProject => localized(
            names::codes::THREAD_NOT_IN_PROJECT,
            text_keys::NOT_IN_PROJECT,
            &[],
        ),
        FolderError::ReorderMismatch => localized(
            names::codes::REORDER_MISMATCH,
            text_keys::REORDER_MISMATCH,
            &[],
        ),
        FolderError::Scope(_) => busy(),
        FolderError::ImportFailed(detail)
        | FolderError::Storage(detail)
        | FolderError::NotReady(detail) => localized(
            codes::STORAGE_FAILED,
            keys::STORAGE_FAILED,
            &[(TEXT_ERROR, &detail)],
        ),
    }
}

/// 账号正在切换（或没登录）：签不出作用域令牌，不写。
fn busy() -> BridgeError {
    localized(codes::NOT_READY, BUSY, &[])
}

fn token(ctx: &HostContext) -> Result<AccountScopeToken, BridgeError> {
    ctx.try_state()
        .and_then(|state| state.issue_account_scope_token())
        .ok_or_else(busy)
}

fn bad_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, BAD_PARAM, &[(TEXT_NAME, name)])
}

fn missing_param(name: &str) -> BridgeError {
    localized(
        codes::BAD_REQUEST,
        keys::MISSING_PARAM,
        &[(TEXT_NAME, name)],
    )
}

fn to_value(value: &impl Serialize) -> BridgeResult {
    serde_json::to_value(value).map_err(|error| BridgeError::bad_request(error.to_string()))
}

/// 必须给、可以是空串的名字（空名由 core 判成 `FOLDER_NAME_INVALID`，不当缺参数）。
fn name_param(params: &Value) -> Result<&str, BridgeError> {
    params
        .get(PARAM_NAME)
        .and_then(Value::as_str)
        .ok_or_else(|| missing_param(PARAM_NAME))
}

fn owned(params: &Value, key: &str) -> Option<String> {
    optional_str(params, key).map(str::to_owned)
}

/// `folders.update` 的改动：`name` 给了就改（空名由 core 拒），`pinned` 给了要是布尔。
fn patch_of(params: &Value) -> Result<FolderPatch, BridgeError> {
    let pinned = match params.get(PARAM_PINNED) {
        None | Some(Value::Null) => None,
        Some(Value::Bool(pinned)) => Some(*pinned),
        Some(_) => return Err(bad_param(PARAM_PINNED)),
    };
    let name = match params.get(PARAM_NAME) {
        None | Some(Value::Null) => None,
        Some(Value::String(name)) => Some(name.clone()),
        Some(_) => return Err(bad_param(PARAM_NAME)),
    };
    Ok(FolderPatch {
        name,
        icon: owned(params, PARAM_ICON),
        color: owned(params, PARAM_COLOR),
        pinned,
    })
}

/// `ordered_ids`：字符串数组。
fn ordered_ids(params: &Value) -> Result<Vec<String>, BridgeError> {
    let items = params
        .get(PARAM_ORDERED_IDS)
        .and_then(Value::as_array)
        .ok_or_else(|| missing_param(PARAM_ORDERED_IDS))?;
    items
        .iter()
        .map(|item| item.as_str().map(str::to_owned))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| bad_param(PARAM_ORDERED_IDS))
}

/// `conversation.move` 的目标分组：`null` 是移出；必须明确给出，空串不算。
fn move_target(params: &Value) -> Result<Option<String>, BridgeError> {
    match params.get(PARAM_FOLDER_ID) {
        None => Err(missing_param(PARAM_FOLDER_ID)),
        Some(Value::Null) => Ok(None),
        Some(_) => optional_str(params, PARAM_FOLDER_ID)
            .map(|id| Some(id.to_owned()))
            .ok_or_else(|| bad_param(PARAM_FOLDER_ID)),
    }
}

async fn list(ctx: &HostContext, params: &Value) -> BridgeResult {
    let workspace_id = required_str(params, PARAM_WORKSPACE_ID)?;
    let snapshot = ops::list(ctx, workspace_id).await.map_err(fail_of)?;
    to_value(&snapshot)
}

async fn create(ctx: &HostContext, params: &Value) -> BridgeResult {
    let input = FolderCreate {
        workspace_id: required_str(params, PARAM_WORKSPACE_ID)?.to_owned(),
        name: name_param(params)?.to_owned(),
        icon: owned(params, PARAM_ICON),
        color: owned(params, PARAM_COLOR),
    };
    let folder = ops::create(ctx, &token(ctx)?, input)
        .await
        .map_err(fail_of)?;
    Ok(json!({ FIELD_FOLDER: to_value(&folder)? }))
}

async fn update(ctx: &HostContext, params: &Value) -> BridgeResult {
    let folder_id = required_str(params, PARAM_FOLDER_ID)?;
    let patch = patch_of(params)?;
    let folder = ops::update(ctx, &token(ctx)?, folder_id, patch)
        .await
        .map_err(fail_of)?;
    Ok(json!({ FIELD_FOLDER: to_value(&folder)? }))
}

async fn delete(ctx: &HostContext, params: &Value) -> BridgeResult {
    let folder_id = required_str(params, PARAM_FOLDER_ID)?;
    ops::delete(ctx, &token(ctx)?, folder_id)
        .await
        .map_err(fail_of)?;
    Ok(json!({ FIELD_DELETED: true, FIELD_ID: folder_id }))
}

async fn reorder(ctx: &HostContext, params: &Value) -> BridgeResult {
    let workspace_id = required_str(params, PARAM_WORKSPACE_ID)?;
    let ids = ordered_ids(params)?;
    ops::reorder(ctx, &token(ctx)?, workspace_id, ids)
        .await
        .map_err(fail_of)?;
    Ok(json!({ FIELD_OK: true }))
}

async fn move_thread(ctx: &HostContext, params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?;
    let folder_id = move_target(params)?;
    ops::move_thread(ctx, &token(ctx)?, thread_id, folder_id.clone())
        .await
        .map_err(fail_of)?;
    Ok(json!({ PARAM_THREAD_ID: thread_id, PARAM_FOLDER_ID: folder_id }))
}

#[cfg(test)]
#[path = "folders_tests.rs"]
mod tests;
