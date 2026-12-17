//! 侧栏分组的手机帧（`folder.create / rename / pin / delete`、`conversation.move`，配对方案 §6.11）：
//! 图形版和纯终端两种模式都由宿主处理，读写走 [`crate::folders_core`]（与图形版侧栏、终端桥同一份
//! user.db），回执码与原先前端 bridgeOrganize.ts 一致。
//!
//! 改动后 core 广播 `folders_changed`：图形版前端的分组 store 重拉，手机桥随 store 变化推
//! `projects.changed`；纯终端业务层订阅同一事件刷新投影（`headless/folders.rs`）。目标状态已满足时
//! 不写库、不广播，照样回 ok。
use serde_json::{json, Map, Value};

use super::super::events::MobileInboundPayload;
use super::headless::ack::{self, code, fail, internal, ok, Ack, Fail};
use crate::folders_core::constants::MAX_FOLDERS_PER_WORKSPACE;
use crate::folders_core::{
    self as folders, FolderCreate, FolderError, FolderPatch, Missing, SidebarFolder,
};
use crate::host::context::HostContext;
use crate::state::AccountScopeToken;

mod frame {
    pub const MOVE: &str = "conversation.move";
    pub const CREATE: &str = "folder.create";
    pub const RENAME: &str = "folder.rename";
    pub const PIN: &str = "folder.pin";
    pub const DELETE: &str = "folder.delete";
}

/// 这里接的帧类型。
const KINDS: &[&str] = &[
    frame::MOVE,
    frame::CREATE,
    frame::RENAME,
    frame::PIN,
    frame::DELETE,
];

mod field {
    pub const CONVERSATION_ID: &str = "conversation_id";
    pub const PROJECT_ID: &str = "project_id";
    pub const FOLDER_ID: &str = "folder_id";
    pub const NAME: &str = "name";
    pub const ICON: &str = "icon";
    pub const COLOR: &str = "color";
    pub const PINNED: &str = "pinned";
}

mod msg {
    pub const NAME_EMPTY: &str = "name is empty";
    /// 全局对话不能放进分组（同 bridgeOrganize.ts，手机按这个原因提示）。
    pub const NOT_IN_PROJECT: &str = "not_in_project";
    pub const FOLDER_NOT_FOUND: &str = "folder not found";
    pub const NO_ACCOUNT: &str = "no signed-in account on the desktop";
    pub const SAVE_FAILED: &str = "desktop could not save the group";
    pub const UNSUPPORTED: &str = "unsupported";
}

/// 这一帧由宿主的分组处理接手。
pub(super) fn handles(kind: &str) -> bool {
    KINDS.contains(&kind)
}

/// 接手一帧：异步处理完回执给发来的那台手机。
pub(super) fn deliver(payload: MobileInboundPayload) {
    crate::runtime::spawn_background(async move {
        let MobileInboundPayload {
            device_id,
            frame_id,
            kind,
            body,
        } = payload;
        let body = if body.is_object() { body } else { json!({}) };
        let ack = handle(&kind, &body).await;
        ack::reply(&device_id, &frame_id, &kind, ack);
    });
}

async fn handle(kind: &str, body: &Value) -> Ack {
    let ctx =
        crate::host::context().map_err(|error| Fail::new(code::DESKTOP_UNAVAILABLE, error))?;
    match kind {
        frame::MOVE => move_thread(ctx, body).await,
        frame::CREATE => create(ctx, body).await,
        frame::RENAME => rename(ctx, body).await,
        frame::PIN => pin(ctx, body).await,
        frame::DELETE => delete(ctx, body).await,
        _ => fail(code::BAD_REQUEST, msg::UNSUPPORTED),
    }
}

/// core 的失败换成手机已认识的回执码。
fn fail_of(error: FolderError) -> Fail {
    match error {
        FolderError::NameInvalid => Fail::new(code::BAD_REQUEST, msg::NAME_EMPTY),
        FolderError::LimitExceeded => Fail::new(
            code::BAD_REQUEST,
            format!("at most {MAX_FOLDERS_PER_WORKSPACE} groups"),
        ),
        FolderError::NotFound(Missing::Folder) => Fail::new(code::NOT_FOUND, msg::FOLDER_NOT_FOUND),
        FolderError::NotFound(_) => Fail::new(code::NOT_FOUND, ""),
        FolderError::ThreadNotInProject => Fail::new(code::BAD_REQUEST, msg::NOT_IN_PROJECT),
        FolderError::ReorderMismatch => Fail::new(code::BAD_REQUEST, ""),
        FolderError::NotReady(detail) => Fail::new(code::DESKTOP_UNAVAILABLE, detail),
        FolderError::Scope(error) => {
            Fail::new(code::REJECTED, error.message).internal(internal::SCOPE_REJECTED)
        }
        FolderError::ImportFailed(detail) | FolderError::Storage(detail) => {
            tracing::warn!(%detail, "mobile folder update failed");
            Fail::new(code::INTERNAL, msg::SAVE_FAILED)
        }
    }
}

/// 当前账号的作用域令牌；没登录（或宿主没就绪）按作用域复核没过回 `rejected`。
fn token(ctx: &HostContext) -> Result<AccountScopeToken, Fail> {
    ctx.try_state()
        .and_then(|state| state.issue_account_scope_token())
        .ok_or_else(|| {
            Fail::new(code::REJECTED, msg::NO_ACCOUNT).internal(internal::SCOPE_REJECTED)
        })
}

fn optional_str(body: &Value, key: &str) -> Option<String> {
    body.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// 这个项目里的这个分组；不在（或不在这个项目里）回 `not_found`。
async fn folder_in(ctx: &HostContext, body: &Value) -> Result<SidebarFolder, Fail> {
    let project_id = ack::str_of(body, field::PROJECT_ID);
    let folder_id = ack::str_of(body, field::FOLDER_ID);
    let snapshot = folders::list(ctx, project_id).await.map_err(fail_of)?;
    snapshot
        .folders
        .into_iter()
        .find(|folder| folder.id == folder_id)
        .ok_or_else(|| Fail::new(code::NOT_FOUND, ""))
}

/// `conversation.move {conversation_id, folder_id | null}`：`null` 是移出分组。
async fn move_thread(ctx: &HostContext, body: &Value) -> Ack {
    let thread_id = ack::str_of(body, field::CONVERSATION_ID);
    let project = folders::thread_project(ctx, thread_id)
        .await
        .map_err(fail_of)?;
    let folder_id = match body.get(field::FOLDER_ID) {
        Some(Value::Null) => None,
        _ => Some(ack::str_of(body, field::FOLDER_ID).to_owned()),
    };
    if folder_id.as_deref() == Some("") {
        return fail(code::BAD_REQUEST, "");
    }
    if project.is_none() {
        return fail(code::BAD_REQUEST, msg::NOT_IN_PROJECT);
    }
    folders::move_thread(ctx, &token(ctx)?, thread_id, folder_id)
        .await
        .map_err(fail_of)?;
    ok()
}

/// `folder.create {project_id, name, icon?, color?}` → `{folder_id}`；图标、颜色不认识用默认。
async fn create(ctx: &HostContext, body: &Value) -> Ack {
    let input = FolderCreate {
        workspace_id: ack::str_of(body, field::PROJECT_ID).to_owned(),
        name: ack::str_of(body, field::NAME).to_owned(),
        icon: optional_str(body, field::ICON),
        color: optional_str(body, field::COLOR),
    };
    let folder = folders::create(ctx, &token(ctx)?, input)
        .await
        .map_err(fail_of)?;
    let mut reply = Map::new();
    reply.insert(field::FOLDER_ID.to_owned(), Value::from(folder.id));
    Ok(Value::Object(reply))
}

/// `folder.rename {project_id, folder_id, name}`。
async fn rename(ctx: &HostContext, body: &Value) -> Ack {
    let folder = folder_in(ctx, body).await?;
    let patch = FolderPatch {
        name: Some(ack::str_of(body, field::NAME).to_owned()),
        ..FolderPatch::default()
    };
    folders::update(ctx, &token(ctx)?, &folder.id, patch)
        .await
        .map_err(fail_of)?;
    ok()
}

/// `folder.pin {project_id, folder_id, pinned}`；已是目标状态直接 ok。
async fn pin(ctx: &HostContext, body: &Value) -> Ack {
    let Some(pinned) = body.get(field::PINNED).and_then(Value::as_bool) else {
        return fail(code::BAD_REQUEST, "");
    };
    let folder = folder_in(ctx, body).await?;
    if folder.pinned == pinned {
        return ok();
    }
    let patch = FolderPatch {
        pinned: Some(pinned),
        ..FolderPatch::default()
    };
    folders::update(ctx, &token(ctx)?, &folder.id, patch)
        .await
        .map_err(fail_of)?;
    ok()
}

/// `folder.delete {project_id, folder_id}`：组里的对话回到项目根层。
async fn delete(ctx: &HostContext, body: &Value) -> Ack {
    let folder = folder_in(ctx, body).await?;
    folders::delete(ctx, &token(ctx)?, &folder.id)
        .await
        .map_err(fail_of)?;
    ok()
}

#[cfg(test)]
#[path = "organize_tests.rs"]
mod tests;
