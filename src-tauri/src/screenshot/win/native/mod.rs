//! 原生截图覆盖层（Windows，0.4.7）：每块屏一个自建的 Win32 弹出窗口，Direct2D 画冻结帧与框选，
//! 不再起 WebView。行为、外观由平台无关的 [`crate::screenshot::engine`] 决定，这里只做系统一侧。
//!
//! 每次会话起一条独立 UI 线程（显式栈大小），自带消息循环，所有窗口和图形对象只在这条线程上用；
//! 别的线程只通过线程消息（[`close`] / [`raise`] / 提交被拒）和它打交道，不碰它的窗口句柄。
//! UI 线程从不同步调 Tauri（会排到主线程等结果，而主线程激活窗口时又可能同步等本线程，死锁）：
//! 取消、提交、报错都扔到后台任务里走 [`super::flow`]。

mod clipboard;
mod commit;
mod constants;
mod d2d;
mod draw;
mod effects;
mod export;
mod ime;
mod input_map;
mod screen_window;
mod shapes;
mod snap_win;
mod text;
mod thread;
mod ui;
mod uia;
mod window;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use tauri::AppHandle;
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;

use self::constants::{
    UI_THREAD_NAME, UI_THREAD_STACK_BYTES, WM_COMMIT_REJECTED, WM_SESSION_CLOSE, WM_SESSION_RAISE,
};
use crate::screen_capture::Monitor;
use crate::screenshot::engine::tools::Brush;

/// 起一次覆盖层要的全部东西。
pub(crate) struct Launch {
    pub(crate) app: AppHandle,
    pub(crate) session_id: String,
    /// 每块屏的显示器和冻结帧（和账本共用的那一份）。
    pub(crate) screens: Vec<(Monitor, Arc<Vec<u8>>)>,
    pub(crate) dark: bool,
    /// 已解析好的语言包名（`engine::i18n::resolve_locale`）。
    pub(crate) locale: &'static str,
    /// 上次记住的涂抹马赛克笔触档；点选新档时写回 `user_root` 下的偏好库。
    pub(crate) brush: Brush,
    pub(crate) user_root: PathBuf,
    /// 进 `start` 的时刻与取完帧的时刻，量首帧各段耗时用。
    pub(crate) started: Instant,
    pub(crate) captured: Instant,
}

/// 正在跑的 UI 线程。
struct Running {
    session_id: String,
    thread_id: u32,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

fn running() -> MutexGuard<'static, Option<Running>> {
    RUNNING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 起 UI 线程并立即返回；建窗失败由线程自己以失败结束会话，卡住由 `start::watch` 的期限兜底。
pub(crate) fn open(launch: Launch) -> Result<(), String> {
    std::thread::Builder::new()
        .name(UI_THREAD_NAME.into())
        .stack_size(UI_THREAD_STACK_BYTES)
        .spawn(move || thread::run(launch))
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// UI 线程建好消息队列后登记自己。会话已经结束（建线程期间被取消）返回 `false`，线程直接退出。
///
/// 持着本锁查账本：[`close`] 总在账本结束会话之后才拿本锁，所以要么这里看到会话已结束，
/// 要么 [`close`] 看到登记，不会漏掉关闭。
fn register(session_id: &str, thread_id: u32) -> bool {
    let mut running = running();
    if !super::flow::is_current(session_id) {
        return false;
    }
    *running = Some(Running {
        session_id: session_id.to_owned(),
        thread_id,
    });
    true
}

/// UI 线程退出时注销（只注销自己，不碰后来的会话）。
fn unregister(thread_id: u32) {
    let mut running = running();
    if running
        .as_ref()
        .is_some_and(|current| current.thread_id == thread_id)
    {
        *running = None;
    }
}

/// 会话结束：让 UI 线程销毁窗口并退出。没有这个会话的线程时什么都不做。
pub(crate) fn close(session_id: &str) {
    let thread_id = {
        let mut running = running();
        match running.as_ref() {
            Some(current) if current.session_id == session_id => {
                running.take().map(|current| current.thread_id)
            }
            _ => None,
        }
    };
    if let Some(thread_id) = thread_id {
        post(thread_id, WM_SESSION_CLOSE);
    }
}

/// 已有会话时又触发截图：把覆盖层提到前面。
pub(crate) fn raise(session_id: &str) {
    if let Some(thread_id) = thread_of(session_id) {
        post(thread_id, WM_SESSION_RAISE);
    }
}

/// 宿主拒了这次提交：让覆盖层显示失败提示，可以重提或取消。
fn reject_commit(session_id: &str) {
    if let Some(thread_id) = thread_of(session_id) {
        post(thread_id, WM_COMMIT_REJECTED);
    }
}

fn thread_of(session_id: &str) -> Option<u32> {
    running()
        .as_ref()
        .filter(|current| current.session_id == session_id)
        .map(|current| current.thread_id)
}

/// 投一条线程消息；线程已退出时返回 `false`。
fn post(thread_id: u32, message: u32) -> bool {
    // SAFETY: 向本模块起的 UI 线程投递自定义线程消息；它在登记前已经建好消息队列。
    let posted = unsafe { PostThreadMessageW(thread_id, message, WPARAM(0), LPARAM(0)) };
    if let Err(error) = &posted {
        tracing::debug!(%error, message, "screenshot overlay message not posted");
    }
    posted.is_ok()
}
