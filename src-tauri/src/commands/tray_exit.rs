//! 托盘菜单「退出」前先问前端有没有未保存的文件（0.4.5，用户 11-17）。
//!
//! 流程：宿主给主窗口发 `tray_exit_requested`（payload 是请求号），前端用
//! [`window_tray_exit_respond`] 回话：
//! - `exit`：没有未保存的文件，或用户在确认框里选了保存 / 不保存 → 退出；
//! - `waiting`：有未保存的文件、确认框已弹出 → 停止计时，把主窗口拉到前台，等用户选；
//! - `cancel`：用户选了取消 → 不退出。
//!
//! [`TRAY_EXIT_RESPONSE_TIMEOUT`] 内前端没有回话（窗口已销毁、页面在重载、前端卡死）就按原来的
//! 行为直接退出，托盘「退出」仍是前端卡死时的逃生口。岛形态和主窗口不存在时直接退出，与系统
//! 关闭在「退出」偏好下的处理一致（见 `window_close_policy`）。

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, Emitter, Manager};

use crate::commands::error::CommandResult;
use crate::commands::window_close_policy::exit_with;
use crate::commands::window_form::{self, AppForm};
use crate::crash::ExitReason;
use crate::ipc::constants::{events, windows};

/// 等前端第一次回话的时长；超时按原行为直接退出。
pub(crate) const TRAY_EXIT_RESPONSE_TIMEOUT: Duration = Duration::from_millis(3_000);
const LOG_TARGET: &str = "stabledge::tray_exit";

/// 前端对 `tray_exit_requested` 的回话。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrayExitResponse {
    /// 确认框已弹出，等用户选择。
    Waiting,
    /// 可以退出。
    Exit,
    /// 用户取消，不退出。
    Cancel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    /// 已发请求，等前端第一次回话（计时中）。
    Pending(u32),
    /// 前端已弹确认框，等用户选（不计时）。
    Waiting(u32),
}

/// 回话之后宿主要做的事。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GateOutcome {
    Nothing,
    Exit,
    RevealMain,
}

/// 托盘退出的请求状态；纯逻辑，便于单测。
#[derive(Debug)]
pub(crate) struct TrayExitGate {
    phase: Phase,
    last_id: u32,
}

impl TrayExitGate {
    pub(crate) const fn new() -> Self {
        Self {
            phase: Phase::Idle,
            last_id: 0,
        }
    }

    /// 托盘点了「退出」：开一个新请求（之前没回完的请求作废），返回请求号。
    pub(crate) fn begin(&mut self) -> u32 {
        self.last_id = self.last_id.wrapping_add(1);
        self.phase = Phase::Pending(self.last_id);
        self.last_id
    }

    /// 计时到点：这个请求仍没有回话就该退出。
    pub(crate) fn timed_out(&mut self, id: u32) -> bool {
        if self.phase != Phase::Pending(id) {
            return false;
        }
        self.phase = Phase::Idle;
        true
    }

    pub(crate) fn respond(&mut self, id: u32, response: TrayExitResponse) -> GateOutcome {
        match response {
            // 用户已在确认框里选了保存 / 不保存：期间又点过托盘「退出」（请求号已换）也照样退出。
            TrayExitResponse::Exit => {
                self.phase = Phase::Idle;
                GateOutcome::Exit
            }
            TrayExitResponse::Waiting if self.phase == Phase::Pending(id) => {
                self.phase = Phase::Waiting(id);
                GateOutcome::RevealMain
            }
            TrayExitResponse::Cancel if self.is_current(id) => {
                self.phase = Phase::Idle;
                GateOutcome::Nothing
            }
            _ => GateOutcome::Nothing,
        }
    }

    fn is_current(&self, id: u32) -> bool {
        matches!(self.phase, Phase::Pending(p) | Phase::Waiting(p) if p == id)
    }
}

static GATE: Mutex<TrayExitGate> = Mutex::new(TrayExitGate::new());

fn gate() -> MutexGuard<'static, TrayExitGate> {
    GATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn exit_from_tray(app: &AppHandle) {
    exit_with(app, ExitReason::TrayExit);
}

/// 托盘菜单「退出」：先问前端；岛形态 / 没有主窗口时直接退出。
pub(crate) fn request_tray_exit(app: &AppHandle) {
    let island = window_form::current() == AppForm::Island;
    if island || app.get_window(windows::MAIN).is_none() {
        exit_from_tray(app);
        return;
    }
    let id = gate().begin();
    if let Err(error) = app.emit_to(windows::MAIN, events::TRAY_EXIT_REQUESTED, id) {
        tracing::warn!(target: LOG_TARGET, %error, "emit tray exit request failed; exiting");
        gate().timed_out(id);
        exit_from_tray(app);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(TRAY_EXIT_RESPONSE_TIMEOUT);
        if gate().timed_out(id) {
            tracing::warn!(target: LOG_TARGET, id, "frontend did not answer tray exit; exiting");
            exit_from_tray(&app);
        }
    });
}

/// 前端回话托盘「退出」请求，见模块文档。请求号对不上的 `waiting` / `cancel` 忽略。
#[tauri::command]
#[specta::specta]
pub fn window_tray_exit_respond(
    app: AppHandle,
    request_id: u32,
    response: TrayExitResponse,
) -> CommandResult<()> {
    let outcome = gate().respond(request_id, response);
    tracing::info!(target: LOG_TARGET, request_id, ?response, ?outcome, "tray exit response");
    match outcome {
        GateOutcome::Exit => exit_from_tray(&app),
        GateOutcome::RevealMain => super::window::restore_main_window_from_tray(&app),
        GateOutcome::Nothing => {}
    }
    Ok(())
}

#[cfg(test)]
#[path = "tray_exit_tests.rs"]
mod tests;
