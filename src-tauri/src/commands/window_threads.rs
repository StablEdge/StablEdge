//! 多窗口：对话归窗口的宿主命令。
//!
//! 一个对话同一时间只在一个工作区窗口里打开（登记表见 [`crate::storage::window_threads`]）；
//! 项目不互斥。在别的窗口打开着的对话，由那个窗口拉到前台并切过去，发起窗口不动。
//! 设计见 `docs/多窗口与岛独立窗口方案.md` §3.2，事件见 `docs/events.md` §2.18。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::window_workspace::{build_workspace_window, next_label, open_err, reveal};
use crate::ipc::constants::{events, windows as win_labels};
use crate::state::AppState;
use crate::storage::db::open_user_db;
use crate::storage::{window_threads, window_workspaces};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Window};

/// 对话已在别的窗口打开（`thread_open_in_new_window`）；前端改调 `thread_focus_owner_window`。
pub const THREAD_IN_OTHER_WINDOW: &str = "THREAD_IN_OTHER_WINDOW";
/// 没有别的窗口打开该对话（`thread_focus_owner_window`）；调用方就地打开。
pub const THREAD_NOT_IN_OTHER_WINDOW: &str = "THREAD_NOT_IN_OTHER_WINDOW";

/// 某个窗口打开着的一条对话。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct WindowThreadOwner {
    pub thread_id: String,
    pub window_label: String,
}

/// `window_threads_sync` 的结果：已被别的窗口打开、本次没登记的对话。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct WindowThreadsSync {
    pub rejected: Vec<WindowThreadOwner>,
}

#[derive(Clone, Serialize)]
struct OwnersChangedPayload {
    owners: Vec<WindowThreadOwner>,
}

#[derive(Clone, Serialize)]
struct FocusThreadPayload {
    thread_id: String,
}

fn owners(pairs: Vec<(String, String)>) -> Vec<WindowThreadOwner> {
    pairs
        .into_iter()
        .map(|(thread_id, window_label)| WindowThreadOwner {
            thread_id,
            window_label,
        })
        .collect()
}

/// 登记变化后广播全量登记（含各窗口自己），各窗口过滤掉自己的 label 后整表替换缓存。
pub(crate) fn notify_owners_changed<R: Runtime>(app: &AppHandle<R>) {
    let payload = OwnersChangedPayload {
        owners: owners(window_threads::all()),
    };
    if let Err(error) = app.emit(events::WINDOW_THREAD_OWNERS_CHANGED, payload) {
        tracing::warn!(%error, "emit window_thread_owners_changed failed");
    }
}

/// 账号作用域切换：各窗口登记的项目与对话都属于旧账号，全部作废并广播。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn clear_window_registries<R: Runtime>(app: &AppHandle<R>) {
    window_workspaces::clear();
    window_threads::clear();
    notify_owners_changed(app);
}

fn in_other_window(thread_id: &str, owner: &str) -> SerializableError {
    SerializableError::new(
        THREAD_IN_OTHER_WINDOW,
        format!("thread {thread_id} is already open in window {owner}"),
    )
}

fn not_in_other_window(thread_id: &str) -> SerializableError {
    SerializableError::new(
        THREAD_NOT_IN_OTHER_WINDOW,
        format!("thread {thread_id} is not open in another window"),
    )
}

/// 对话所在项目；查不到（对话不在、读库失败）按全局。
fn thread_workspace(user_root: &Path, thread_id: &str) -> Option<String> {
    let found = open_user_db(user_root)
        .map_err(|error| error.to_string())
        .and_then(|conn| {
            crate::peer::inbox::thread_workspace(&conn, thread_id).map_err(|e| e.to_string())
        });
    match found {
        Ok(workspace) => workspace.flatten().filter(|uuid| !uuid.is_empty()),
        Err(error) => {
            tracing::warn!(%error, thread_id, "thread_open_in_new_window: read thread workspace");
            None
        }
    }
}

/// 新建工作区窗口，返回其 label。`thread_id` 有值：对话登记到新窗口（原先在调用窗口就移过去），
/// 新窗口启动后打开它，当前项目 = 该对话的项目；`None`：空窗口，当前项目跟调用窗口。
#[tauri::command]
#[specta::specta]
pub async fn thread_open_in_new_window(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    thread_id: Option<String>,
) -> CommandResult<String> {
    let caller = window.label();
    if let Some(id) = thread_id.as_deref() {
        if let Some(owner) = window_threads::owner_except(id, caller) {
            return Err(in_other_window(id, &owner));
        }
    }
    // 调用窗口从此按自己的登记值解析项目，不再跟着持久化值（会随新窗口聚焦改写）走。
    let current = window_workspaces::active_uuid_for(&state.user_root(), caller)
        .map_err(|e| open_err("workspace", e))?;
    window_workspaces::ensure(caller, current.as_deref());
    let workspace = match thread_id.as_deref() {
        Some(id) => thread_workspace(&state.user_root(), id),
        None => current,
    };
    let label = next_label();
    window_workspaces::claim(&label, workspace.as_deref());
    let mut moved_from_caller = false;
    if let Some(id) = thread_id.as_deref() {
        moved_from_caller = window_threads::owner_of(id).as_deref() == Some(caller);
        if let Err(owner) = window_threads::assign(&label, id, Some(caller)) {
            window_workspaces::forget(&label);
            return Err(in_other_window(id, &owner));
        }
        window_threads::set_boot(&label, id);
        notify_owners_changed(&app);
    }
    if let Err(error) = build_workspace_window(&app, &window, &label) {
        if let Some(id) = thread_id.as_deref().filter(|_| moved_from_caller) {
            let _ = window_threads::assign(caller, id, Some(&label));
        }
        window_workspaces::forget(&label);
        if window_threads::forget(&label) || moved_from_caller {
            notify_owners_changed(&app);
        }
        return Err(error);
    }
    Ok(label)
}

/// 把打开着该对话的另一个窗口拉到前台，并只通知它切到这条对话，返回它的 label。
#[tauri::command]
#[specta::specta]
pub async fn thread_focus_owner_window(
    app: AppHandle,
    window: Window,
    thread_id: String,
) -> CommandResult<String> {
    let Some(owner) = window_threads::owner_except(&thread_id, window.label()) else {
        return Err(not_in_other_window(&thread_id));
    };
    // 按 `Window` 取：主窗口挂着浏览器标签时 `get_webview_window` 是 None。
    let Some(target) = app.get_window(&owner) else {
        if window_threads::forget(&owner) {
            notify_owners_changed(&app);
        }
        return Err(not_in_other_window(&thread_id));
    };
    reveal(&target);
    app.emit_to(
        tauri::EventTarget::webview_window(owner.as_str()),
        events::WINDOW_FOCUS_THREAD,
        FocusThreadPayload { thread_id },
    )
    .map_err(|e| {
        SerializableError::new(
            crate::commands::window::codes::OP_FAILED,
            format!("thread_focus_owner_window.emit: {e}"),
        )
    })?;
    Ok(owner)
}

/// 调用窗口上报自己当前打开着的全部对话（各分栏标签并集），整组替换登记。
#[tauri::command]
#[specta::specta]
pub async fn window_threads_sync(
    app: AppHandle,
    window: Window,
    thread_ids: Vec<String>,
) -> CommandResult<WindowThreadsSync> {
    if !win_labels::is_workspace_window(window.label()) {
        return Ok(WindowThreadsSync { rejected: vec![] });
    }
    let outcome = window_threads::sync(window.label(), thread_ids);
    if outcome.changed {
        notify_owners_changed(&app);
    }
    Ok(WindowThreadsSync {
        rejected: owners(outcome.rejected),
    })
}

/// 除调用窗口外，各窗口打开着的对话。
#[tauri::command]
#[specta::specta]
pub async fn window_thread_owners(window: Window) -> CommandResult<Vec<WindowThreadOwner>> {
    Ok(owners(window_threads::except(window.label())))
}

/// 新窗口启动时取一次「为哪条对话而开」，取后清掉；`main` 与空窗口为 `None`。
#[tauri::command]
#[specta::specta]
pub async fn window_boot_thread(window: Window) -> CommandResult<Option<String>> {
    Ok(window_threads::take_boot(window.label()))
}
