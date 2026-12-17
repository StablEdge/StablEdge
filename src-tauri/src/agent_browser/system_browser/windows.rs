//! Windows 实现：EnumWindows 定位 + UI Automation 读页 + PrintWindow 截图。
//!
//! 全部在调用方给的阻塞线程里跑（`spawn_blocking`）：UIA 是 COM 客户端，每次调用自行
//! `CoInitializeEx` / `CoUninitialize`；线程已被别处以另一种套间初始化时（`RPC_E_CHANGED_MODE`）
//! 沿用现有套间，不再配对 uninit。

use super::{
    browser_from_process, is_browser_window_class, normalize_address, strip_title_suffix,
    tidy_text, BrowserWindow, SystemPage,
};
use crate::agent_browser::AgentBrowserError;
use std::ffi::c_void;
use windows::core::{Interface, BOOL};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::{VARIANT, VT_I4};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTextPattern,
    IUIAutomationValuePattern, TreeScope_Descendants, UIA_ControlTypePropertyId,
    UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_TextPatternId, UIA_ValuePatternId,
    UIA_CONTROLTYPE_ID,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowLongW, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, PW_RENDERFULLCONTENT,
    WS_EX_TOOLWINDOW,
};

/// `VT_I4` VARIANT（UIA 属性条件的控件类型值）。
fn variant_i32(value: i32) -> VARIANT {
    let mut variant = VARIANT::default();
    // SAFETY: 零初始化的 VARIANT 上写 vt 与 lVal 是合法的 union 用法。
    unsafe {
        let inner = &mut *variant.Anonymous.Anonymous;
        inner.vt = VT_I4;
        inner.Anonymous.lVal = value;
    }
    variant
}

fn internal(step: &str, error: impl std::fmt::Display) -> AgentBrowserError {
    AgentBrowserError::Internal(format!("system browser {step}: {error}"))
}

fn no_browser() -> AgentBrowserError {
    AgentBrowserError::NoTarget(
        "岛模式下未找到打开的系统浏览器窗口（Edge / Chrome / Firefox）；若要访问网页请在 agent 浏览器里 open"
            .to_string(),
    )
}

fn wide_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    // SAFETY: buf 有效且长度按元素数传入。
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    if len <= 0 {
        return String::new();
    }
    wide_to_string(&buf[..len as usize])
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 1024];
    // SAFETY: 同上。
    let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if len <= 0 {
        return String::new();
    }
    wide_to_string(&buf[..len as usize])
}

fn process_image_path(hwnd: HWND) -> Option<String> {
    let mut pid = 0u32;
    // SAFETY: pid 指针有效。
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    // SAFETY: 标准 Win32 调用；句柄在函数末尾关闭。
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        Some(wide_to_string(&buf[..len as usize]))
    }
}

/// 这扇顶层窗是否是「用户能看到的浏览器主窗」。
fn classify(hwnd: HWND) -> Option<BrowserWindow> {
    // SAFETY: 只读查询。
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if ex_style & WS_EX_TOOLWINDOW.0 != 0 {
            return None;
        }
    }
    if !is_browser_window_class(&class_name(hwnd)) {
        return None;
    }
    let browser = browser_from_process(&process_image_path(hwnd)?)?;
    let title = window_title(hwnd);
    // Chromium 还有一些无标题的辅助顶层窗（拖拽预览、通知）；主窗一定有标题。
    if title.is_empty() {
        return None;
    }
    Some(BrowserWindow {
        hwnd: hwnd.0 as isize,
        browser,
        title,
    })
}

unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: lparam 是本次 EnumWindows 调用栈上的 `Option<BrowserWindow>` 指针。
    let slot = unsafe { &mut *(lparam.0 as *mut Option<BrowserWindow>) };
    if let Some(found) = classify(hwnd) {
        *slot = Some(found);
        return BOOL(0);
    }
    BOOL(1)
}

/// 用户当前的浏览器窗口：前台窗是浏览器则取它，否则按 Z 序取最上面的一扇。
pub(super) fn locate_browser_window() -> Option<BrowserWindow> {
    // SAFETY: 只读查询。
    let foreground = unsafe { GetForegroundWindow() };
    if let Some(found) = classify(foreground) {
        return Some(found);
    }
    let mut slot: Option<BrowserWindow> = None;
    // SAFETY: 回调只在本调用期间使用 slot。
    let _ = unsafe { EnumWindows(Some(enum_proc), LPARAM(&mut slot as *mut _ as isize)) };
    slot
}

/// COM 套间守卫：成功初始化才配对 `CoUninitialize`。
struct ComGuard(bool);

impl ComGuard {
    fn init() -> Self {
        // SAFETY: 标准 COM 初始化；返回 S_FALSE / RPC_E_CHANGED_MODE 都表示线程已可用。
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        ComGuard(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: 与成功的 CoInitializeEx 配对。
            unsafe { CoUninitialize() };
        }
    }
}

fn control_type_condition(
    automation: &IUIAutomation,
    control_type: UIA_CONTROLTYPE_ID,
) -> Result<windows::Win32::UI::Accessibility::IUIAutomationCondition, AgentBrowserError> {
    // SAFETY: COM 调用，参数生命周期覆盖调用。
    unsafe {
        automation
            .CreatePropertyCondition(UIA_ControlTypePropertyId, &variant_i32(control_type.0))
            .map_err(|e| internal("uia condition", e))
    }
}

fn element_name(element: &IUIAutomationElement) -> String {
    // SAFETY: COM 调用。
    unsafe {
        element
            .CurrentName()
            .map(|b| b.to_string())
            .unwrap_or_default()
    }
}

/// 地址栏 URL：遍历所有 `Edit`，取第一个值像 URL 的。
fn address_bar_url(automation: &IUIAutomation, root: &IUIAutomationElement) -> Option<String> {
    let condition = control_type_condition(automation, UIA_EditControlTypeId).ok()?;
    // SAFETY: COM 调用。
    unsafe {
        let edits = root.FindAll(TreeScope_Descendants, &condition).ok()?;
        let count = edits.Length().ok()?;
        for index in 0..count {
            let Ok(edit) = edits.GetElement(index) else {
                continue;
            };
            let Ok(pattern) = edit.GetCurrentPattern(UIA_ValuePatternId) else {
                continue;
            };
            let Ok(value) = pattern.cast::<IUIAutomationValuePattern>() else {
                continue;
            };
            let Ok(text) = value.CurrentValue() else {
                continue;
            };
            if let Some(url) = normalize_address(&text.to_string()) {
                return Some(url);
            }
        }
    }
    None
}

/// 页面文档：第一个 `Document` 控件，取 Name（= 页面标题）与 TextPattern 全文。
fn document_snapshot(
    automation: &IUIAutomation,
    root: &IUIAutomationElement,
    max_chars: usize,
) -> Option<(String, String)> {
    let condition = control_type_condition(automation, UIA_DocumentControlTypeId).ok()?;
    // SAFETY: COM 调用。
    unsafe {
        let document = root.FindFirst(TreeScope_Descendants, &condition).ok()?;
        let title = element_name(&document);
        let text = document
            .GetCurrentPattern(UIA_TextPatternId)
            .ok()
            .and_then(|p| p.cast::<IUIAutomationTextPattern>().ok())
            .and_then(|tp| tp.DocumentRange().ok())
            // 多取一些再由 tidy_text 压空行、按字符截断。
            .and_then(|range| {
                range
                    .GetText((max_chars * 2).min(i32::MAX as usize) as i32)
                    .ok()
            })
            .map(|b| b.to_string())
            .unwrap_or_default();
        Some((title, text))
    }
}

pub(super) fn read_page(max_chars: usize) -> Result<SystemPage, AgentBrowserError> {
    let window = locate_browser_window().ok_or_else(no_browser)?;
    let _com = ComGuard::init();
    // SAFETY: COM 调用；hwnd 来自刚枚举到的存活窗口。
    let (automation, root) = unsafe {
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| internal("uia create", e))?;
        let root = automation
            .ElementFromHandle(HWND(window.hwnd as *mut c_void))
            .map_err(|e| internal("uia root", e))?;
        (automation, root)
    };
    let url = address_bar_url(&automation, &root).unwrap_or_default();
    let (doc_title, raw_text) =
        document_snapshot(&automation, &root, max_chars).unwrap_or_default();
    let title = if doc_title.trim().is_empty() {
        strip_title_suffix(&window.title, window.browser)
    } else {
        doc_title
    };
    Ok(SystemPage {
        hwnd: window.hwnd,
        browser: window.browser.to_string(),
        url,
        title,
        text: tidy_text(&raw_text, max_chars),
    })
}

/// GDI 资源守卫：函数任何提前返回都释放。
struct Gdi {
    screen: windows::Win32::Graphics::Gdi::HDC,
    mem: windows::Win32::Graphics::Gdi::HDC,
    bitmap: windows::Win32::Graphics::Gdi::HBITMAP,
}

impl Drop for Gdi {
    fn drop(&mut self) {
        // SAFETY: 句柄均由本结构创建且未被释放。
        unsafe {
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            let _ = DeleteDC(self.mem);
            ReleaseDC(None, self.screen);
        }
    }
}

pub(super) fn capture_png() -> Result<(BrowserWindow, Vec<u8>), AgentBrowserError> {
    let window = locate_browser_window().ok_or_else(no_browser)?;
    let hwnd = HWND(window.hwnd as *mut c_void);
    let mut rect = RECT::default();
    // SAFETY: 只读查询。
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|e| internal("window rect", e))?;
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    if width <= 0 || height <= 0 {
        return Err(internal("window rect", "empty window"));
    }
    // SAFETY: 标准 GDI 抓屏流程；所有句柄交给 Gdi 守卫释放。
    let pixels = unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let gdi = Gdi {
            screen,
            mem,
            bitmap,
        };
        let previous = SelectObject(gdi.mem, HGDIOBJ(gdi.bitmap.0));
        let ok = PrintWindow(hwnd, gdi.mem, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT));
        SelectObject(gdi.mem, previous);
        if !ok.as_bool() {
            return Err(internal("PrintWindow", "returned FALSE"));
        }
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // 负高度 = 自上而下的行序。
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buffer = vec![0u8; (width as usize) * (height as usize) * 4];
        let lines = GetDIBits(
            gdi.mem,
            gdi.bitmap,
            0,
            height as u32,
            Some(buffer.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        if lines == 0 {
            return Err(internal("GetDIBits", "returned 0 lines"));
        }
        buffer
    };
    let png = encode_png(width as u32, height as u32, pixels)?;
    Ok((window, png))
}

/// BGRA（GDI）→ RGBA → PNG。alpha 通道 GDI 不保证，统一置为不透明。
fn encode_png(width: u32, height: u32, mut bgra: Vec<u8>) -> Result<Vec<u8>, AgentBrowserError> {
    for px in bgra.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 0xFF;
    }
    let image = image::RgbaImage::from_raw(width, height, bgra)
        .ok_or_else(|| internal("encode", "pixel buffer size mismatch"))?;
    let mut out = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut out, image::ImageOutputFormat::Png)
        .map_err(|e| internal("encode png", e))?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 需要有一扇打开的 Edge / Chrome 窗口：`cargo test --lib system_browser -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn smoke_reads_the_users_browser() {
        let page = read_page(2_000).expect("read page");
        eprintln!(
            "browser={} url={} title={} text_len={}",
            page.browser,
            page.url,
            page.title,
            page.text.chars().count()
        );
        assert!(!page.browser.is_empty());
        let (_, png) = capture_png().expect("capture");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
        let out = std::env::temp_dir().join("stabledge-system-browser-smoke.png");
        std::fs::write(&out, &png).unwrap();
        eprintln!("png {} bytes -> {}", png.len(), out.display());
    }

    #[test]
    fn locate_does_not_panic_without_browser_assumptions() {
        // 有没有浏览器都不该 panic；只验证调用路径安全。
        let _ = locate_browser_window();
    }
}
