//! 图形版调度入口（设计 §7）：带上前端执行器拉起两种宿主共用的到期 tick loop
//! （[`super::headless_due`]，判定与分派在 [`super::dispatch`]）。
//!
//! 前端执行器只做两件事：找最近聚焦的工作区窗口、把 `TASK_DUE` 发给它。找窗口要应用句柄，
//! 所以留在图形版构建里；分派逻辑本身不碰窗口与句柄。

use super::dispatch::Frontend;
use crate::commands::window_workspace::last_focused_workspace_window;
use crate::host::context::HostContext;
use crate::ipc::constants::events as ipc_events;
use crate::ipc::payloads::TaskDuePayload;

/// app setup 阶段拉起调度 tick loop（常驻后台任务，随进程退出）。
pub fn start<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    super::thread::tick::start();
    super::headless_due::spawn(Some(Box::new(WindowFrontend { app })));
}

/// 图形版窗口里的前端图引擎。
struct WindowFrontend<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> Frontend for WindowFrontend<R> {
    fn has_window(&self) -> bool {
        last_focused_workspace_window(&self.app).is_some()
    }

    fn run(&self, ctx: &HostContext, payload: &TaskDuePayload) -> bool {
        // 多窗口下只交给最近聚焦的一个窗口，否则每个窗口各跑一遍。
        let Some(window) = last_focused_workspace_window(&self.app) else {
            return false;
        };
        match ctx.emit_to(window.label(), ipc_events::TASK_DUE, payload.clone()) {
            Ok(()) => true,
            Err(e) => {
                tracing::warn!("task_sched.emit_due: task={} err={}", payload.task_id, e);
                false
            }
        }
    }
}
