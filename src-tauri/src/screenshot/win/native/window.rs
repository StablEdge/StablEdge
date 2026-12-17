//! 覆盖窗口：窗口类、建窗、窗口过程。窗口过程只把系统消息翻成 [`Input`] 交给 [`super::ui`]，
//! 自己不存状态。

use windows::core::{BOOL, HSTRING, PCWSTR};
use windows::Win32::Foundation::{
    GetLastError, ERROR_CLASS_ALREADY_EXISTS, HWND, LPARAM, LRESULT, WPARAM,
};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
use windows::Win32::Graphics::Gdi::{BeginPaint, EndPaint, InvalidateRect, PAINTSTRUCT};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::UiaRootObjectId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, KillTimer, LoadCursorW, PostMessageW, RegisterClassExW,
    SetCursor, SetTimer, SetWindowPos, CS_DBLCLKS, HTCLIENT, IDC_ARROW, IDC_CROSS, IDC_IBEAM,
    IDC_SIZEALL, IDC_SIZENESW, IDC_SIZENS, IDC_SIZENWSE, IDC_SIZEWE, SWP_NOACTIVATE, SWP_NOZORDER,
    WM_CAPTURECHANGED, WM_CHAR, WM_CLOSE, WM_DESTROY, WM_DISPLAYCHANGE, WM_DPICHANGED,
    WM_ERASEBKGND, WM_GETOBJECT, WM_IME_STARTCOMPOSITION, WM_PAINT, WM_SETCURSOR, WM_TIMER,
    WNDCLASSEXW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

use super::constants::{
    WINDOW_CLASS_NAME, WM_CANCEL_DEFERRED, WM_CAPTURE_LOST_DEFERRED, WM_UIA_INVOKE, WORD_MASK,
};
use super::input_map::{char_of, input_of, timer_id, timer_of};
use super::{ime, ui, uia};
use crate::screen_capture::Monitor;
use crate::screenshot::engine::input::{Input, Timer};
use crate::screenshot::engine::press::CursorKind;
use crate::screenshot::engine::toolbar::ToolbarButton;
use crate::screenshot::win::constants::OVERLAY_TITLE;

/// 消息已处理（`WM_ERASEBKGND` 返回非零 = 背景已擦，`WM_SETCURSOR` 返回非零 = 指针已设）。
const HANDLED_NONZERO: LRESULT = LRESULT(1);
const HANDLED: LRESULT = LRESULT(0);

/// 登记窗口类（进程内一次；后来的会话再登记会报「已存在」，当成功）。
pub(super) fn register_class() -> Result<(), String> {
    // SAFETY: 取本模块所在映像的句柄，不增加引用计数。
    let module = unsafe { GetModuleHandleW(PCWSTR::null()) }.map_err(|error| error.to_string())?;
    let class = WNDCLASSEXW {
        cbSize: u32::try_from(std::mem::size_of::<WNDCLASSEXW>()).unwrap_or_default(),
        // 要双击消息（双击选区提交）。
        style: CS_DBLCLKS,
        lpfnWndProc: Some(wndproc),
        hInstance: module.into(),
        // 不给类指针和背景刷：指针按状态在 WM_SETCURSOR 里设，整窗每帧由 Direct2D 画满。
        lpszClassName: WINDOW_CLASS_NAME,
        ..Default::default()
    };
    // SAFETY: 结构在调用期间有效；类名是静态字符串。
    let atom = unsafe { RegisterClassExW(&class) };
    // SAFETY: 紧接着读本线程的最后错误码。
    if atom == 0 && unsafe { GetLastError() } != ERROR_CLASS_ALREADY_EXISTS {
        return Err(windows::core::Error::from_win32().to_string());
    }
    Ok(())
}

/// 建一块屏的覆盖窗口（先不显示）：无边框弹出、置顶、不进任务栏，按物理坐标铺满显示器。
pub(super) fn create(monitor: Monitor) -> Result<HWND, String> {
    let (width, height) = physical_size(monitor)?;
    let title = HSTRING::from(OVERLAY_TITLE);
    // SAFETY: 类已登记；标题在调用期间有效；不传父窗口、菜单和创建参数。
    unsafe {
        let module = GetModuleHandleW(PCWSTR::null()).map_err(|error| error.to_string())?;
        CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            WINDOW_CLASS_NAME,
            &title,
            WS_POPUP,
            monitor.x,
            monitor.y,
            width,
            height,
            None,
            None,
            Some(module.into()),
            None,
        )
    }
    // 先不接输入法：快捷键不被组字吃掉，打文字时再接（`ime.rs`）。
    .inspect(|&hwnd| ime::set_enabled(hwnd, false))
    .map_err(|error| error.to_string())
}

/// DWM 隐身 / 现身。隐身的窗口照常显示、绘制，只是不合成到屏上：先隐身显示并画好首帧、
/// 再一起现身，用户看到的第一帧就是冻结画面，不会先闪一下空窗口。失败只影响这点观感，记一笔。
pub(super) fn set_cloaked(hwnd: HWND, cloaked: bool) {
    let value = BOOL::from(cloaked);
    let size = u32::try_from(std::mem::size_of::<BOOL>()).unwrap_or_default();
    // SAFETY: hwnd 是本线程建的覆盖窗口；value 在调用期间有效，大小就是 BOOL。
    let set = unsafe {
        DwmSetWindowAttribute(hwnd, DWMWA_CLOAK, std::ptr::from_ref(&value).cast(), size)
    };
    if let Err(error) = set {
        tracing::debug!(%error, cloaked, "screenshot overlay cloak not set");
    }
}

/// 把窗口放回它的显示器（跨 DPI 时系统会建议别的尺寸，覆盖层不跟，永远铺满原屏）。
pub(super) fn place(hwnd: HWND, monitor: Monitor) {
    let Ok((width, height)) = physical_size(monitor) else {
        return;
    };
    // SAFETY: hwnd 是本线程建的覆盖窗口。
    let placed = unsafe {
        SetWindowPos(
            hwnd,
            None,
            monitor.x,
            monitor.y,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE,
        )
    };
    if let Err(error) = placed {
        tracing::debug!(%error, "screenshot overlay not re-placed");
    }
}

fn physical_size(monitor: Monitor) -> Result<(i32, i32), String> {
    let width = i32::try_from(monitor.width).map_err(|_| "monitor too wide")?;
    let height = i32::try_from(monitor.height).map_err(|_| "monitor too tall")?;
    Ok((width, height))
}

/// 标记整窗要重画。
pub(super) fn invalidate(hwnd: HWND) {
    // SAFETY: hwnd 是本线程建的覆盖窗口；不擦背景（整窗由 Direct2D 画满）。
    let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
}

/// 换系统指针。
pub(super) fn set_cursor(kind: CursorKind) {
    let name = match kind {
        CursorKind::Cross => IDC_CROSS,
        CursorKind::Move => IDC_SIZEALL,
        CursorKind::SizeNwse => IDC_SIZENWSE,
        CursorKind::SizeNesw => IDC_SIZENESW,
        CursorKind::SizeWe => IDC_SIZEWE,
        CursorKind::SizeNs => IDC_SIZENS,
        CursorKind::Arrow => IDC_ARROW,
        CursorKind::Text => IDC_IBEAM,
    };
    // SAFETY: 系统预置指针，不用释放。
    match unsafe { LoadCursorW(None, name) } {
        // SAFETY: 句柄刚取到，是有效的系统指针。
        Ok(cursor) => unsafe {
            SetCursor(Some(cursor));
        },
        Err(error) => tracing::debug!(%error, "screenshot cursor not loaded"),
    }
}

/// 起（或重起）一个一次性定时器；同编号重起会替掉上一个（悬停换了按钮就重新计时）。
pub(super) fn start_timer(hwnd: HWND, timer: Timer, ms: u32) {
    // SAFETY: hwnd 是本线程建的覆盖窗口；不给回调，到点发 WM_TIMER。
    if unsafe { SetTimer(Some(hwnd), timer_id(timer), ms, None) } == 0 {
        tracing::debug!(?timer, "screenshot overlay timer not started");
    }
}

fn ctrl_down() -> bool {
    // SAFETY: 只读本线程处理当前消息时的按键状态；最高位为 1（负数）表示按着。
    let state = unsafe { GetKeyState(i32::from(VK_CONTROL.0)) };
    state < 0
}

/// 丢了鼠标捕获（别的窗口抢走、系统弹窗、Alt+Tab）：按最后的指针位置收尾拖动。
/// 捕获只是在覆盖窗口之间换手时不算。状态正被借着（重入）时排到消息循环里再收尾。
fn capture_changed(hwnd: HWND, lparam: LPARAM) {
    let next = HWND(lparam.0 as *mut core::ffi::c_void);
    if ui::window_handles().contains(&next) {
        return;
    }
    if !ui::dispatch(hwnd, Input::CaptureLost) {
        // SAFETY: 向本线程建的覆盖窗口投一条自定义消息。
        let posted =
            unsafe { PostMessageW(Some(hwnd), WM_CAPTURE_LOST_DEFERRED, WPARAM(0), LPARAM(0)) };
        if let Err(error) = posted {
            tracing::debug!(%error, "screenshot capture loss not deferred");
        }
    }
}

unsafe extern "system" fn wndproc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            // SAFETY: 系统在本窗口的 WM_PAINT 里要求成对调用 BeginPaint / EndPaint。
            unsafe { BeginPaint(hwnd, &mut paint) };
            ui::paint(hwnd);
            // SAFETY: 同上。
            let _ = unsafe { EndPaint(hwnd, &paint) };
            return HANDLED;
        }
        WM_ERASEBKGND => return HANDLED_NONZERO,
        // Alt+F4 等关窗请求一律不交系统：系统会当场销毁窗口，状态里却留着死句柄，那块屏就丢了。
        // 整次取消，窗口由会话结束时统一销毁。显示器布局变了（插拔、改分辨率）冻结帧已对不上屏，
        // 和看门的轮询一样整次取消，只是更快。状态正被借着（重入）时排到消息循环里再取消。
        WM_CLOSE | WM_DISPLAYCHANGE => {
            if !ui::dispatch(hwnd, Input::Close) {
                // SAFETY: 只读当前线程（UI 线程）的 id。
                super::post(unsafe { GetCurrentThreadId() }, WM_CANCEL_DEFERRED);
            }
            return HANDLED;
        }
        WM_SETCURSOR if (lparam.0 & WORD_MASK) as u32 == HTCLIENT && ui::restore_cursor() => {
            return HANDLED_NONZERO;
        }
        WM_DPICHANGED => {
            if let Some(monitor) = ui::monitor_of(hwnd) {
                place(hwnd, monitor);
                return HANDLED;
            }
        }
        WM_CAPTURECHANGED => {
            capture_changed(hwnd, lparam);
            return HANDLED;
        }
        WM_CAPTURE_LOST_DEFERRED => {
            ui::dispatch(hwnd, Input::CaptureLost);
            return HANDLED;
        }
        // 一个 UTF-16 单元；代理对等后半到了拼成一个字再交状态机。
        WM_CHAR => {
            if let Some(ch) = u16::try_from(wparam.0).ok().and_then(char_of) {
                ui::dispatch(hwnd, Input::Char(ch));
            }
            return HANDLED;
        }
        // 开始组字：组字窗、候选窗摆到插入点，再交默认处理去开系统的组字窗。
        WM_IME_STARTCOMPOSITION => ui::place_ime(hwnd),
        // 读屏要根元素：交出工具条的 UIA 提供者。对象编号是 32 位有符号数，只看低 32 位。
        WM_GETOBJECT if lparam.0 as i32 == UiaRootObjectId => {
            return uia::answer(hwnd, wparam, lparam);
        }
        WM_UIA_INVOKE => {
            if let Some(button) = ToolbarButton::from_ordinal(wparam.0) {
                ui::invoke_button(hwnd, button);
            }
            return HANDLED;
        }
        WM_DESTROY => uia::release(hwnd),
        WM_TIMER => {
            // 定时器都是一次性的：到点先停掉再交状态机。
            // SAFETY: hwnd 是本线程建的覆盖窗口，编号是它起的定时器。
            let _ = unsafe { KillTimer(Some(hwnd), wparam.0) };
            if let Some(timer) = timer_of(wparam.0) {
                ui::dispatch(hwnd, Input::Timer(timer));
            }
            return HANDLED;
        }
        _ => {
            if let Some(input) = input_of(message, wparam, lparam, ctrl_down()) {
                if ui::dispatch(hwnd, input) {
                    return HANDLED;
                }
            }
        }
    }
    // SAFETY: 其余消息交系统默认处理，参数原样转交。
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}
