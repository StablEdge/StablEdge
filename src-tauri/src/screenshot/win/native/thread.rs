//! 覆盖层 UI 线程的一生：进 COM 单线程套间 → 建消息队列并登记 → 建窗、隐身画好首帧、一起现身 →
//! 跑消息循环 → 销毁窗口、注销、出套间。

use std::time::Instant;

use tauri::AppHandle;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Gdi::UpdateWindow;
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyWindow, DispatchMessageW, GetCursorPos, GetMessageW, PeekMessageW, SetForegroundWindow,
    SetWindowPos, ShowWindow, TranslateMessage, HWND_TOPMOST, MSG, PM_NOREMOVE, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE,
};

use super::constants::{
    WM_CANCEL_DEFERRED, WM_COMMIT_REJECTED, WM_EXPORT_READY, WM_SESSION_CLOSE, WM_SESSION_RAISE,
};
use super::d2d::Graphics;
use super::screen_window::ScreenWindow;
use super::ui::{self, Ui, UiConfig};
use super::{commit, snap_win, window, Launch};
use crate::screenshot::codes::{retry, SCREENSHOT_OVERLAY_FAILED};
use crate::screenshot::win::{flow, overlay};

/// UI 线程入口。
pub(super) fn run(launch: Launch) {
    let app = launch.app.clone();
    let session_id = launch.session_id.clone();
    // 窗口按物理像素铺满各屏，要求本线程是每显示器 DPI 感知。现在进程级已是 PMv2，这里显式再设一次，
    // 以后宿主改了进程级设置也不影响覆盖层。失败（旧系统）返回空，照用进程级设置。
    // SAFETY: 只改当前线程的 DPI 感知，参数是系统常量。
    if unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }
        .is_invalid()
    {
        tracing::debug!("screenshot overlay thread DPI awareness not set");
    }
    // SAFETY: 本线程第一次进 COM；成功后在函数末尾成对退出。WIC 工厂要求已进套间。
    let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if let Err(error) = com.ok() {
        fail(app, session_id, format!("COM not initialized: {error}"));
        return;
    }
    let mut msg = MSG::default();
    // SAFETY: 先让系统给本线程建消息队列，登记之后别的线程投来的关闭消息才不会丢；只写本地 `msg`。
    let _ = unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE) };
    // SAFETY: 只读当前线程 id。
    let thread_id = unsafe { GetCurrentThreadId() };
    if super::register(&session_id, thread_id) {
        let opened = open(launch);
        if opened.is_ok() {
            pump(&mut msg);
        }
        teardown();
        super::unregister(thread_id);
        // 编码中途结束的会话：已编好的结果没人取了，当场释放（4K 整屏 PNG + DIB 有几十 MB）。
        commit::discard(&session_id);
        if let Err(reason) = opened {
            fail(app, session_id, reason);
        }
    }
    // SAFETY: 和上面成功的 CoInitializeEx 成对；图形对象都已在 teardown / open 里释放。
    unsafe { CoUninitialize() };
}

/// 建窗并显示。先隐身（DWM cloak）显示、同步画好首帧，再一起现身：用户看到的第一帧就是冻结画面。
fn open(launch: Launch) -> Result<(), String> {
    let Launch {
        app,
        session_id,
        screens,
        dark,
        locale,
        brush,
        user_root,
        started,
        captured,
    } = launch;
    let gfx = Graphics::new(locale).map_err(|error| error.to_string())?;
    window::register_class()?;
    let config = UiConfig {
        app,
        session_id: session_id.clone(),
        dark,
        locale,
        brush,
        user_root,
    };
    let mut windows = Vec::with_capacity(screens.len());
    for (monitor, frame) in screens {
        match window::create(monitor) {
            Ok(hwnd) => windows.push(ScreenWindow::new(hwnd, monitor, frame)),
            Err(reason) => {
                // 前面建好的交给 Ui 统一销毁。
                ui::install(Ui::new(config, gfx, windows));
                return Err(reason);
            }
        }
    }
    ui::install(Ui::new(config, gfx, windows));
    let created = Instant::now();
    let handles = ui::window_handles();
    for &hwnd in &handles {
        window::set_cloaked(hwnd, true);
        // SAFETY: hwnd 是本线程刚建的覆盖窗口。返回值是「之前是否可见」，不是成败。
        let _ = unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
        // SAFETY: 同上；同步发 WM_PAINT，回来时首帧已经画好。
        let _ = unsafe { UpdateWindow(hwnd) };
    }
    for &hwnd in &handles {
        window::set_cloaked(hwnd, false);
    }
    bring_to_front();
    let shown = Instant::now();
    flow::mark_shown(&session_id);
    tracing::info!(
        session_id = %session_id,
        capture_ms = millis(started, captured),
        windows_ms = millis(captured, created),
        first_paint_ms = millis(created, shown),
        total_ms = millis(started, shown),
        "screenshot overlay shown"
    );
    // 吸附用的窗口快照放在现身之后拍，不占首帧时间；覆盖窗口自己按类名滤掉。
    if let Some((_, monitors)) = ui::windows_and_monitors() {
        ui::set_windows(snap_win::snapshot(&monitors));
    }
    tracing::debug!(
        session_id = %session_id,
        snapshot_ms = millis(shown, Instant::now()),
        "screenshot window snapshot taken"
    );
    Ok(())
}

fn millis(from: Instant, to: Instant) -> u128 {
    to.saturating_duration_since(from).as_millis()
}

/// 消息循环。线程消息（窗口句柄为空）在这里处理，窗口消息照常分发。
fn pump(msg: &mut MSG) {
    loop {
        // SAFETY: 取本线程的消息；返回 0 是 WM_QUIT，-1 是出错。
        let got = unsafe { GetMessageW(msg, None, 0, 0) };
        if got.0 <= 0 {
            if got.0 < 0 {
                tracing::warn!("screenshot overlay message loop failed");
            }
            return;
        }
        if msg.hwnd.0.is_null() {
            match msg.message {
                WM_SESSION_CLOSE => return,
                WM_SESSION_RAISE => bring_to_front(),
                WM_COMMIT_REJECTED => ui::commit_rejected(),
                WM_EXPORT_READY => commit::on_encoded(),
                WM_CANCEL_DEFERRED => commit::cancel(),
                _ => {}
            }
            continue;
        }
        // 文字标注要字符消息：按键经 TranslateMessage 生成 WM_CHAR（输入法上屏的字也走这条）。
        // 快捷键仍看 WM_KEYDOWN 的按键码；Esc、Enter、退格顺带生成的控制字符由文字框滤掉。
        // SAFETY: 翻译并分发本线程刚取到的窗口消息；返回值只表示有没有生成字符消息。
        unsafe {
            let _ = TranslateMessage(msg);
            DispatchMessageW(msg);
        }
    }
}

/// 销毁窗口、释放图形对象（先摘掉状态：销毁过程中再进窗口过程的消息都交默认处理）。
fn teardown() {
    let Some(state) = ui::uninstall() else {
        return;
    };
    for hwnd in state.window_handles() {
        // SAFETY: hwnd 是本线程建的覆盖窗口；销毁会顺带放开鼠标捕获。
        if let Err(error) = unsafe { DestroyWindow(hwnd) } {
            tracing::debug!(%error, "screenshot overlay window not destroyed");
        }
    }
    drop(state);
}

/// 全部覆盖窗口提到最前，焦点给光标所在那块屏（键盘 Esc / Enter 落在那里）。
fn bring_to_front() {
    let Some((windows, monitors)) = ui::windows_and_monitors() else {
        return;
    };
    for &hwnd in &windows {
        // SAFETY: hwnd 是本线程建的覆盖窗口；只改 Z 序。
        let raised = unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
        };
        if let Err(error) = raised {
            tracing::debug!(%error, "screenshot overlay not raised");
        }
    }
    let mut cursor = POINT::default();
    // SAFETY: 只写本地的 `cursor`。
    let point = unsafe { GetCursorPos(&mut cursor) }
        .ok()
        .map(|()| (f64::from(cursor.x), f64::from(cursor.y)));
    let focus = overlay::monitor_under(point, &monitors);
    if let Some(&hwnd) = windows.get(focus) {
        focus_window(hwnd);
    }
}

fn focus_window(hwnd: HWND) {
    // SAFETY: hwnd 是本线程建的覆盖窗口。快捷键消息让本进程拿到前台权，不用 AttachThreadInput。
    if !unsafe { SetForegroundWindow(hwnd) }.as_bool() {
        tracing::debug!("screenshot overlay not brought to the foreground");
    }
}

/// 覆盖层起不来：以失败结束会话。经后台任务走宿主流程，UI 线程不同步调 Tauri。
fn fail(app: AppHandle, session_id: String, reason: String) {
    tracing::warn!(%session_id, %reason, "screenshot overlay failed");
    crate::runtime::spawn_background(async move {
        let _ = flow::end_failed(&app, &session_id, retry(SCREENSHOT_OVERLAY_FAILED, reason));
    });
}
