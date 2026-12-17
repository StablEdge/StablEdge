//! 全局快捷键的系统一侧：一条常驻线程跑消息循环，`RegisterHotKey` 绑在这条线程上
//! （窗口句柄为空，不建窗口）。注册和注销必须在同一线程，所以状态机
//! [`HotkeyManager`] 只住在这条线程里：别的线程把要做的事打包成闭包送进通道，
//! 再投一条线程消息把它叫醒，结果经 oneshot 送回。
//!
//! 线程在第一次用到时起，之后跟进程同生共死（退出登录只是注销快捷键）。

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::AppHandle;
use windows::Win32::Foundation::{ERROR_HOTKEY_ALREADY_REGISTERED, LPARAM, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY,
};

use super::accelerator::Accelerator;
use super::manager::{HotkeyBackend, HotkeyManager, RegisterError};

/// 「通道里有活」的线程消息。
const WM_JOBS: u32 = WM_APP + 1;
/// 等新线程报上线程 id 的上限；超时按起不来处理。
const THREAD_START_TIMEOUT: Duration = Duration::from_secs(5);
const THREAD_NAME: &str = "stabledge-screenshot-hotkey";

pub(crate) type Manager = HotkeyManager<Win32Backend>;
type Job = Box<dyn FnOnce(&mut Manager) + Send>;

/// 系统调用后端。只在快捷键线程上构造和使用。
pub(crate) struct Win32Backend;

impl HotkeyBackend for Win32Backend {
    fn register(&mut self, id: i32, chord: Accelerator) -> Result<(), RegisterError> {
        let modifiers = HOT_KEY_MODIFIERS(chord.modifiers) | MOD_NOREPEAT;
        // SAFETY: 窗口句柄为空 = 绑当前线程；本后端只在快捷键线程上调用，注销也在这里。
        unsafe { RegisterHotKey(None, id, modifiers, chord.vk) }.map_err(|error| {
            if error.code() == ERROR_HOTKEY_ALREADY_REGISTERED.to_hresult() {
                RegisterError::Conflict
            } else {
                RegisterError::Failed(error.to_string())
            }
        })
    }

    fn unregister(&mut self, id: i32) {
        // SAFETY: 同上；id 没登记过时系统返回失败，无副作用，忽略。
        let _ = unsafe { UnregisterHotKey(None, id) };
    }
}

struct Worker {
    jobs: Sender<Job>,
    thread_id: u32,
}

static WORKER: Mutex<Option<Worker>> = Mutex::new(None);

fn worker() -> MutexGuard<'static, Option<Worker>> {
    WORKER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 快捷键线程是否已经起了。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn is_running() -> bool {
    worker().is_some()
}

/// 在快捷键线程上对状态机做一件事并取回结果。线程还没起时用 `app` 起一条
/// （快捷键按下时要用它开始截图）。
pub(crate) async fn run<T, F>(app: &AppHandle, job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut Manager) -> T + Send + 'static,
{
    let (reply, result) = tokio::sync::oneshot::channel();
    post(
        app,
        Box::new(move |manager| {
            let _ = reply.send(job(manager));
        }),
    )?;
    result
        .await
        .map_err(|_| "screenshot hotkey thread dropped the request".to_owned())
}

fn post(app: &AppHandle, job: Job) -> Result<(), String> {
    let mut slot = worker();
    if slot.is_none() {
        *slot = Some(spawn(app.clone())?);
    }
    let Some(current) = slot.as_ref() else {
        return Err("screenshot hotkey thread unavailable".to_owned());
    };
    if current.jobs.send(job).is_err() {
        // 线程已经退出（消息循环出错）：丢掉，下次再起。
        *slot = None;
        return Err("screenshot hotkey thread stopped".to_owned());
    }
    // SAFETY: 向本模块起的线程投递自定义消息；线程的消息队列在报上 id 之前已经建好。
    unsafe { PostThreadMessageW(current.thread_id, WM_JOBS, WPARAM(0), LPARAM(0)) }
        .map_err(|error| error.to_string())
}

fn spawn(app: AppHandle) -> Result<Worker, String> {
    let (jobs, inbox) = mpsc::channel::<Job>();
    let (ready, started) = mpsc::channel::<u32>();
    std::thread::Builder::new()
        .name(THREAD_NAME.into())
        .spawn(move || pump(app, inbox, ready))
        .map_err(|error| error.to_string())?;
    let thread_id = started
        .recv_timeout(THREAD_START_TIMEOUT)
        .map_err(|error| format!("screenshot hotkey thread did not start: {error}"))?;
    Ok(Worker { jobs, thread_id })
}

fn pump(app: AppHandle, inbox: Receiver<Job>, ready: Sender<u32>) {
    let mut manager = HotkeyManager::new(Win32Backend);
    let mut msg = MSG::default();
    // SAFETY: 先让系统给本线程建消息队列，之后别的线程投来的消息才不会丢；只读写本地 `msg`。
    unsafe {
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let _ = ready.send(GetCurrentThreadId());
    }
    loop {
        // SAFETY: 取本线程的消息（窗口句柄为空 = 线程消息与全部窗口消息）；返回 0 是 WM_QUIT，-1 是出错。
        let got = unsafe { GetMessageW(&mut msg, None, 0, 0) };
        if got.0 <= 0 {
            tracing::warn!(code = got.0, "screenshot hotkey message loop ended");
            break;
        }
        match msg.message {
            WM_HOTKEY => {
                // 系统 id 放在 wParam 里，一定是本模块登记的 1 / 2，转换不会截断。
                let id = i32::try_from(msg.wParam.0).unwrap_or_default();
                if manager.is_live(id) {
                    crate::screenshot::win::on_hotkey(&app);
                }
            }
            WM_JOBS => {
                while let Ok(job) = inbox.try_recv() {
                    job(&mut manager);
                }
            }
            _ => {}
        }
    }
    manager.clear();
}
