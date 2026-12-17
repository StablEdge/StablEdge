//! 三个入口（图形版命令、终端桥、手机随行）共用的异步操作：取 `AppState`、写操作先拿账号作用域
//! 写锁并校验 token（与 `commands/thread_safety.rs` 同口径），在阻塞线程上跑 [`super::store`] 的
//! SQL，有实际改动才广播 `folders_changed`。

use std::path::PathBuf;

use rusqlite::Connection;

use super::constants::HOST_STATE_NOT_READY;
use super::import::ImportOutcome;
use super::normalize::new_folder_id;
use super::notify::notify_changed;
use super::store::{self, now_ms};
use super::types::{
    FolderCreate, FolderError, FolderImportEntry, FolderPatch, FolderSnapshot, Missing,
    SidebarFolder,
};
use crate::commands::scope_guard::account_write_guard;
use crate::host::context::HostContext;
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::user_db_pool::with_user_db_as;
use crate::storage::db::{thread_workspace_binding, ThreadBinding};

/// 写操作名，进作用域校验的日志与错误文案。
mod op {
    pub const CREATE: &str = "folders_create";
    pub const UPDATE: &str = "folders_update";
    pub const DELETE: &str = "folders_delete";
    pub const REORDER: &str = "folders_reorder";
    pub const MOVE_THREAD: &str = "folders_move_thread";
    pub const IMPORT: &str = "folders_import";
}

fn app_state(ctx: &HostContext) -> Result<&AppState, FolderError> {
    ctx.try_state()
        .ok_or_else(|| FolderError::NotReady(HOST_STATE_NOT_READY.to_owned()))
}

/// 在阻塞线程上借一条 user.db 连接跑 `f`。
async fn on_db<T: Send + 'static>(
    root: PathBuf,
    f: impl FnOnce(&Connection) -> Result<T, FolderError> + Send + 'static,
) -> Result<T, FolderError> {
    tokio::task::spawn_blocking(move || {
        with_user_db_as(&root, |conn: &mut Connection| f(&*conn), FolderError::from)
    })
    .await
    .map_err(|error| FolderError::Storage(error.to_string()))?
}

/// 拿写锁、校验 token 后在阻塞线程上跑一个写操作；写锁一直持有到写完。
async fn write<T: Send + 'static>(
    ctx: &HostContext,
    token: &AccountScopeToken,
    operation: &'static str,
    f: impl FnOnce(&Connection) -> Result<T, FolderError> + Send + 'static,
) -> Result<T, FolderError> {
    let state = app_state(ctx)?;
    let _scope = account_write_guard(state, token, operation)
        .await
        .map_err(FolderError::Scope)?;
    on_db(state.user_root(), f).await
}

/// 一个项目的分组与归属（已按显示顺序排好）。项目不在或没有分组时是空列表。
pub async fn list(ctx: &HostContext, workspace_id: &str) -> Result<FolderSnapshot, FolderError> {
    let root = app_state(ctx)?.user_root();
    let workspace_id = workspace_id.to_owned();
    on_db(root, move |conn| {
        store::snapshot(conn, &workspace_id).map_err(FolderError::from)
    })
    .await
}

/// 所有有分组的项目（图形版启动时一次拉全）。
pub async fn list_all(ctx: &HostContext) -> Result<Vec<FolderSnapshot>, FolderError> {
    let root = app_state(ctx)?.user_root();
    on_db(root, |conn| {
        let mut snapshots = Vec::new();
        for workspace_id in store::workspaces_with_folders(conn)? {
            snapshots.push(store::snapshot(conn, &workspace_id)?);
        }
        Ok(snapshots)
    })
    .await
}

/// 对话所在项目：`Ok(None)` 是全局对话，对话不在报 `NotFound(Thread)`。手机随行按图形版口径
/// 先拦全局对话再移动（含移出），要先知道这一条在哪。
pub async fn thread_project(
    ctx: &HostContext,
    thread_id: &str,
) -> Result<Option<String>, FolderError> {
    let root = app_state(ctx)?.user_root();
    let thread_id = thread_id.to_owned();
    on_db(root, move |conn| {
        match thread_workspace_binding(conn, &thread_id)? {
            ThreadBinding::Missing => Err(FolderError::NotFound(Missing::Thread)),
            ThreadBinding::Global => Ok(None),
            ThreadBinding::Workspace(uuid) => Ok(Some(uuid)),
        }
    })
    .await
}

pub async fn create(
    ctx: &HostContext,
    token: &AccountScopeToken,
    input: FolderCreate,
) -> Result<SidebarFolder, FolderError> {
    let id = new_folder_id();
    let folder = write(ctx, token, op::CREATE, move |conn| {
        store::create(conn, &input, &id, now_ms())
    })
    .await?;
    notify_changed(ctx, &folder.workspace_id);
    Ok(folder)
}

/// 改名 / 图标 / 颜色 / 置顶；目标状态已满足时原样返回、不广播。
pub async fn update(
    ctx: &HostContext,
    token: &AccountScopeToken,
    folder_id: &str,
    patch: FolderPatch,
) -> Result<SidebarFolder, FolderError> {
    let folder_id = folder_id.to_owned();
    let (folder, changed) = write(ctx, token, op::UPDATE, move |conn| {
        store::update(conn, &folder_id, &patch, now_ms())
    })
    .await?;
    if changed {
        notify_changed(ctx, &folder.workspace_id);
    }
    Ok(folder)
}

/// 删分组；组里的对话回到项目根层。
pub async fn delete(
    ctx: &HostContext,
    token: &AccountScopeToken,
    folder_id: &str,
) -> Result<(), FolderError> {
    let folder_id = folder_id.to_owned();
    let workspace_id = write(ctx, token, op::DELETE, move |conn| {
        store::delete(conn, &folder_id)
    })
    .await?;
    notify_changed(ctx, &workspace_id);
    Ok(())
}

pub async fn reorder(
    ctx: &HostContext,
    token: &AccountScopeToken,
    workspace_id: &str,
    ordered_ids: Vec<String>,
) -> Result<(), FolderError> {
    let workspace = workspace_id.to_owned();
    let changed = write(ctx, token, op::REORDER, move |conn| {
        store::reorder(conn, &workspace, &ordered_ids, now_ms())
    })
    .await?;
    if changed {
        notify_changed(ctx, workspace_id);
    }
    Ok(())
}

/// 把对话移进分组；`folder_id` 为 `None` 是移出。目标状态已满足时不广播。
pub async fn move_thread(
    ctx: &HostContext,
    token: &AccountScopeToken,
    thread_id: &str,
    folder_id: Option<String>,
) -> Result<(), FolderError> {
    let thread_id = thread_id.to_owned();
    let (workspace_id, changed) = write(ctx, token, op::MOVE_THREAD, move |conn| {
        store::move_thread(conn, &thread_id, folder_id.as_deref(), now_ms())
    })
    .await?;
    if changed {
        notify_changed(ctx, &workspace_id);
    }
    Ok(())
}

/// 旧 localStorage 分组的一次性导入（规则见 [`super::import`]）；已导入过回 0。
pub async fn import(
    ctx: &HostContext,
    token: &AccountScopeToken,
    entries: Vec<FolderImportEntry>,
) -> Result<u32, FolderError> {
    let ImportOutcome {
        imported,
        workspaces,
    } = write(ctx, token, op::IMPORT, move |conn| {
        super::import::import(conn, &entries, now_ms())
    })
    .await?;
    for workspace_id in &workspaces {
        notify_changed(ctx, workspace_id);
    }
    Ok(imported)
}
