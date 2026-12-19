//! mac 原生框选覆盖层（AppKit + CoreGraphics，不用 WebView）：每块屏一扇无边框窗口，冻结帧、
//! 选区、标注、工具条、放大镜都由平台无关的 [`engine`] 出绘制指令，这里照着画、把系统事件
//! 交回引擎。结构照搬 Windows 版 `win/native/`：
//!
//! - `lifecycle`：建窗、首帧、现身、焦点、收起（≈ `thread.rs` + `screen_window.rs`）；
//! - `ui` / `effects`：主线程状态与副作用（≈ `ui.rs` / `effects.rs`）；
//! - `view` / `events` / `ime` / `input_map`：事件与输入法（≈ 窗口过程 + IMM）；
//! - `draw` / `shapes` / `text` / `frame`：绘制（≈ Direct2D 的 `draw.rs` / `shapes.rs` / `text.rs`）；
//! - `export` / `commit` / `clipboard`：交结果；`snap`：窗口吸附；`cursor`：指针。
//!
//! 全部 AppKit 调用都在主线程：对外的入口只把活儿排到主队列上，从不阻塞调用方。
//!
//! [`engine`]: crate::screenshot::engine

mod arc;
mod clipboard;
mod commit;
mod cursor;
mod draw;
mod effects;
mod events;
mod export;
mod frame;
mod ime;
mod input_map;
mod lifecycle;
mod shapes;
mod snap;
mod text;
mod ui;
mod view;
mod window;

use std::path::PathBuf;
use std::time::Instant;

use dispatch2::DispatchQueue;
use objc2::MainThreadMarker;
use tauri::AppHandle;

use super::capture::Grabbed;
use crate::screenshot::engine::tools::Brush;

/// 开一次覆盖层要的全部东西（在后台线程备好，整体交给主线程）。
pub(super) struct Launch {
    pub(super) app: AppHandle,
    pub(super) session_id: String,
    /// 主屏在前；每块屏的冻结帧（sRGB BGRA）。
    pub(super) screens: Vec<Grabbed>,
    pub(super) dark: bool,
    pub(super) locale: &'static str,
    pub(super) brush: Brush,
    pub(super) user_root: PathBuf,
    /// 计时：开始截图、抓屏完成（现身时记日志）。
    pub(super) started: Instant,
    pub(super) captured: Instant,
}

/// 在主线程上做 `job`（排队，不等）。
fn on_main(job: impl FnOnce(MainThreadMarker) + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        // SAFETY 说明不需要：主队列上的块一定在主线程跑，这里只是取标记。
        if let Some(mtm) = MainThreadMarker::new() {
            job(mtm);
        }
    });
}

/// 开覆盖层。只是排到主线程；建窗失败由主线程那边按会话结束（`flow::end_failed`）。
pub(super) fn open(launch: Launch) -> Result<(), String> {
    if launch.screens.is_empty() {
        return Err("no display captured".to_owned());
    }
    on_main(move |mtm| lifecycle::open(mtm, launch));
    Ok(())
}

/// 会话结束：收起这次会话的覆盖层（别的会话的不动）。
pub(super) fn close(_app: &AppHandle, session_id: &str) {
    let session_id = session_id.to_owned();
    on_main(move |_| {
        if ui::is_session(&session_id) {
            lifecycle::teardown();
        }
    });
}

/// 又按了一次截图：把正在进行的覆盖层提到最前、拿回键盘。
pub(super) fn raise(_app: &AppHandle, session_id: &str) {
    let session_id = session_id.to_owned();
    on_main(move |mtm| {
        if ui::is_session(&session_id) {
            lifecycle::bring_to_front(mtm);
        }
    });
}

/// 后台编码或宿主拒了这次提交：回到可编辑，显示失败提示。
pub(super) fn reject_commit(session_id: &str) {
    let session_id = session_id.to_owned();
    on_main(move |_| {
        if ui::is_session(&session_id) {
            ui::commit_rejected();
        }
    });
}
