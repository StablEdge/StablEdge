//! Windows：`EnumDisplayMonitors` 列显示器，屏幕 DC `BitBlt` 取整屏；内存位图读回 RGBA 的
//! 公共流程 [`render_rgba`] 也供 `focus::capture` 的 `PrintWindow` 抓窗使用。

use super::Monitor;
use image::RgbaImage;
use windows::core::BOOL;
use windows::Win32::Foundation::{LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
    EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, ReleaseDC, SelectObject, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HMONITOR, MONITORINFO,
    SRCCOPY,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};

/// 100% 缩放对应的 DPI。
const BASE_DPI: f32 = 96.0;
const DEFAULT_SCALE_FACTOR: f32 = 1.0;
const BYTES_PER_PIXEL: usize = 4;
const BITS_PER_PIXEL: u16 = 32;
const OPAQUE_ALPHA: u8 = 0xFF;
/// `MONITORINFO::dwFlags` 中的主显示器标志（winuser.h `MONITORINFOF_PRIMARY`）。
const MONITORINFOF_PRIMARY: u32 = 1;

unsafe extern "system" fn collect_monitor(
    handle: HMONITOR,
    _dc: HDC,
    _rect: *mut RECT,
    state: LPARAM,
) -> BOOL {
    // SAFETY: `state` 是 `monitors()` 栈上 `Vec` 的指针，只在 EnumDisplayMonitors 调用期间使用。
    let found = unsafe { &mut *(state.0 as *mut Vec<HMONITOR>) };
    found.push(handle);
    BOOL(1)
}

pub(crate) fn monitors() -> Result<Vec<Monitor>, String> {
    let mut handles: Vec<HMONITOR> = Vec::new();
    // SAFETY: 回调只在本调用期间解引用 `handles`。
    let ok = unsafe {
        EnumDisplayMonitors(
            None,
            None,
            Some(collect_monitor),
            LPARAM(&mut handles as *mut Vec<HMONITOR> as isize),
        )
    };
    if !ok.as_bool() {
        return Err("EnumDisplayMonitors 失败".to_owned());
    }
    handles.into_iter().map(describe).collect()
}

fn describe(handle: HMONITOR) -> Result<Monitor, String> {
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: `cbSize` 已按结构体大小填写，`info` 由 API 填写。
    if !unsafe { GetMonitorInfoW(handle, &mut info) }.as_bool() {
        return Err("GetMonitorInfoW 失败".to_owned());
    }
    let rect = info.rcMonitor;
    Ok(Monitor {
        x: rect.left,
        y: rect.top,
        width: span(rect.left, rect.right).ok_or("显示器宽度无效")?,
        height: span(rect.top, rect.bottom).ok_or("显示器高度无效")?,
        scale_factor: scale_factor(handle),
        primary: info.dwFlags & MONITORINFOF_PRIMARY != 0,
    })
}

/// `[start, end)` 的正长度；空或反向区间返回 `None`。
fn span(start: i32, end: i32) -> Option<u32> {
    end.checked_sub(start)
        .and_then(|len| u32::try_from(len).ok())
        .filter(|&len| len > 0)
}

fn scale_factor(handle: HMONITOR) -> f32 {
    let (mut dpi_x, mut dpi_y) = (0u32, 0u32);
    // SAFETY: 两个输出指针都指向本栈帧上的有效 u32。
    match unsafe { GetDpiForMonitor(handle, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) } {
        Ok(()) if dpi_x > 0 => dpi_x as f32 / BASE_DPI,
        _ => DEFAULT_SCALE_FACTOR,
    }
}

/// 从屏幕 DC 拷出 `monitor` 覆盖的物理像素区域。
pub(crate) fn capture_monitor(monitor: &Monitor) -> Result<RgbaImage, String> {
    render_rgba(monitor.width, monitor.height, blit_from(monitor))
}

#[path = "win32_bgra.rs"]
mod bgra;
pub(crate) use bgra::capture_monitor_bgra;

/// 把屏幕 DC 上 `monitor` 那块拷进内存 DC 的绘制回调。
fn blit_from(monitor: &Monitor) -> impl FnOnce(HDC, HDC, i32, i32) -> bool {
    let (left, top) = (monitor.x, monitor.y);
    move |mem, screen, width, height| {
        // SAFETY: 两个 DC 都由 `read_back` 持有且在回调期间有效；目标位图尺寸即 width×height。
        unsafe { BitBlt(mem, 0, 0, width, height, Some(screen), left, top, SRCCOPY) }.is_ok()
    }
}

/// GDI 资源守卫：任何提前返回都释放。位图必须在 DC 删除前从 DC 选出（见 [`render_rgba`]）。
struct Gdi {
    screen: HDC,
    mem: HDC,
    bitmap: HBITMAP,
}

impl Drop for Gdi {
    fn drop(&mut self) {
        // SAFETY: 句柄均由本结构创建且只在这里释放一次；无效句柄的释放调用只会返回失败。
        unsafe {
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            let _ = DeleteDC(self.mem);
            ReleaseDC(None, self.screen);
        }
    }
}

/// 建一张与屏幕兼容的 `width`×`height` 内存位图，选进内存 DC 后交给
/// `draw(内存 DC, 屏幕 DC, 宽, 高)` 绘制，再按 32bpp 自上而下读回为不透明 RGBA。
pub(crate) fn render_rgba(
    width: u32,
    height: u32,
    draw: impl FnOnce(HDC, HDC, i32, i32) -> bool,
) -> Result<RgbaImage, String> {
    let mut pixels = read_back(width, height, draw)?;
    bgra_to_opaque_rgba(&mut pixels);
    RgbaImage::from_raw(width, height, pixels).ok_or_else(|| "像素缓冲尺寸不符".to_owned())
}

/// [`render_rgba`] 与 [`capture_monitor_bgra`] 共用的 GDI 流程：读回 32bpp 自上而下的 BGRA 原样字节。
///
/// 读回前位图已从内存 DC 选出，像素缓冲按 `width × height × 4` 分配且与
/// `BITMAPINFOHEADER` 的宽高一致，`GetDIBits` 不会写出缓冲。
fn read_back(
    width: u32,
    height: u32,
    draw: impl FnOnce(HDC, HDC, i32, i32) -> bool,
) -> Result<Vec<u8>, String> {
    let len = pixel_buffer_len(width, height).ok_or("画面尺寸无效")?;
    let w = i32::try_from(width).map_err(|_| "画面宽度超出范围")?;
    let h = i32::try_from(height).map_err(|_| "画面高度超出范围")?;
    // SAFETY: 标准 GDI 取帧流程；所有句柄交给 `Gdi` 守卫释放。
    let pixels = unsafe {
        let screen = GetDC(None);
        let gdi = Gdi {
            screen,
            mem: CreateCompatibleDC(Some(screen)),
            bitmap: CreateCompatibleBitmap(screen, w, h),
        };
        if gdi.screen.is_invalid() || gdi.mem.is_invalid() || gdi.bitmap.is_invalid() {
            return Err("创建 GDI 位图失败".to_owned());
        }
        let previous = SelectObject(gdi.mem, HGDIOBJ(gdi.bitmap.0));
        let drawn = draw(gdi.mem, gdi.screen, w, h);
        SelectObject(gdi.mem, previous);
        if !drawn {
            return Err("绘制到内存位图失败".to_owned());
        }
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                // 负高度 = 自上而下的行序。
                biHeight: -h,
                biPlanes: 1,
                biBitCount: BITS_PER_PIXEL,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buffer = vec![0u8; len];
        let lines = GetDIBits(
            gdi.mem,
            gdi.bitmap,
            0,
            height,
            Some(buffer.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        if lines == 0 {
            return Err("GetDIBits 失败".to_owned());
        }
        buffer
    };
    Ok(pixels)
}

/// 32bpp 帧的字节数；零尺寸或溢出返回 `None`。
fn pixel_buffer_len(width: u32, height: u32) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(BYTES_PER_PIXEL)
}

/// GDI 给的是 BGRA，屏幕与窗口位图的 alpha 不保证有意义：统一转 RGBA 并置为不透明。
fn bgra_to_opaque_rgba(pixels: &mut [u8]) {
    for px in pixels.chunks_exact_mut(BYTES_PER_PIXEL) {
        px.swap(0, 2);
        px[3] = OPAQUE_ALPHA;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn span_requires_a_positive_extent() {
        assert_eq!(span(-2560, 0), Some(2560));
        assert_eq!(span(10, 10), None);
        assert_eq!(span(10, 0), None);
        assert_eq!(span(i32::MIN, i32::MAX), None);
    }

    #[test]
    fn pixel_buffer_len_rejects_empty_and_overflowing_frames() {
        assert_eq!(pixel_buffer_len(3840, 2160), Some(3840 * 2160 * 4));
        assert_eq!(pixel_buffer_len(0, 2160), None);
        assert_eq!(pixel_buffer_len(3840, 0), None);
        assert_eq!(pixel_buffer_len(u32::MAX, u32::MAX), None);
    }

    #[test]
    fn bgra_pixels_become_opaque_rgba() {
        let mut pixels = vec![1, 2, 3, 0, 250, 251, 252, 7];
        bgra_to_opaque_rgba(&mut pixels);
        assert_eq!(pixels, vec![3, 2, 1, 0xFF, 252, 251, 250, 0xFF]);
    }

    fn gdi_object_count() -> u32 {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            GetGuiResources, OpenProcess, GR_GDIOBJECTS, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        // SAFETY: 打开自身进程的查询句柄，用完关闭。
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, std::process::id())
                .expect("open own process");
            let count = GetGuiResources(process, GR_GDIOBJECTS);
            let _ = CloseHandle(process);
            count
        }
    }

    /// 需要桌面会话且应单独运行（GDI 计数是进程级的）：
    /// `cargo test --lib screen_capture::win32 -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn captures_every_monitor_at_its_size_without_leaking_gdi_objects() {
        use windows::Win32::UI::HiDpi::{
            SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        };
        const FRAMES: usize = 20;
        // 与宿主一致（tao 启动时设为 Per-Monitor-V2），否则测试进程拿到的是虚拟化的逻辑尺寸。
        // SAFETY: 只改本测试进程的 DPI 感知；已设置过时失败可忽略。
        let _ =
            unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let monitors = monitors().expect("monitors");
        assert!(!monitors.is_empty());
        assert_eq!(monitors.iter().filter(|m| m.primary).count(), 1);
        for monitor in &monitors {
            let frame = capture_monitor(monitor).expect("frame");
            eprintln!("{monitor:?} -> {}x{}", frame.width(), frame.height());
            assert_eq!(
                (frame.width(), frame.height()),
                (monitor.width, monitor.height)
            );
        }
        let before = gdi_object_count();
        for _ in 0..FRAMES {
            std::hint::black_box(capture_monitor(&monitors[0]).expect("frame"));
        }
        assert_eq!(gdi_object_count(), before);
    }
}
