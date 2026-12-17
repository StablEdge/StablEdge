//! Windows shell 图标提取（仅 Windows 编译）。
//!
//! 取图标会让 shell 按文件类型加载进程内 COM 扩展（网盘、同步盘、Office 套件等的
//! 图标 / 覆盖图标处理程序），它们写坏的堆会在宿主任意位置爆掉。因此：
//! - 所有提取串行跑在一条专用 STA 线程上（`SHGetFileInfoW` 要求调用线程已初始化 COM，
//!   tokio 阻塞线程没有）；
//! - 可执行文件直接用 `ExtractIconExW` 读资源，不经过 shell 扩展；
//! - 其它文件 / 目录只按类型（扩展名 + `SHGFI_USEFILEATTRIBUTES`）取关联图标，不打开
//!   真实文件，也就不会触发针对具体文件的图标处理程序。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// 单次提取的等待上限；超时只放弃本次结果，STA 线程继续处理后续请求。
const ICON_TIMEOUT: Duration = Duration::from_secs(5);
const STA_THREAD_NAME: &str = "stabledge-shell-icon";
const EXECUTABLE_EXTENSION: &str = "exe";

/// 图标从哪里取。
#[derive(Debug, PartialEq, Eq)]
enum IconSource {
    /// 读可执行文件内嵌的图标资源。
    Executable(PathBuf),
    /// 通用文件夹图标。
    Folder,
    /// 按文件名（带扩展名）查类型关联图标，不访问真实文件。
    FileType(OsString),
}

fn icon_source(path: &Path, is_dir: bool) -> IconSource {
    if is_dir {
        return IconSource::Folder;
    }
    let is_exe = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(EXECUTABLE_EXTENSION));
    if is_exe {
        return IconSource::Executable(path.to_path_buf());
    }
    IconSource::FileType(path.file_name().map(OsString::from).unwrap_or_default())
}

type IconJob = (IconSource, Sender<Option<Vec<u8>>>);

static STA_QUEUE: OnceLock<Option<Mutex<Sender<IconJob>>>> = OnceLock::new();

fn sta_queue() -> Option<Sender<IconJob>> {
    let queue = STA_QUEUE.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<IconJob>();
        let spawned = std::thread::Builder::new()
            .name(STA_THREAD_NAME.into())
            .spawn(move || run_sta_worker(rx));
        match spawned {
            Ok(_) => Some(Mutex::new(tx)),
            Err(error) => {
                tracing::warn!(%error, "shell icon STA thread spawn failed");
                None
            }
        }
    });
    let sender = queue.as_ref()?;
    let guard = match sender.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    Some(guard.clone())
}

fn run_sta_worker(rx: mpsc::Receiver<IconJob>) {
    use windows::Win32::System::Com::{
        CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    // SAFETY: 本线程专用于 shell 调用，初始化一次后终生保持 STA，不再 CoUninitialize。
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if hr.is_err() {
        tracing::warn!(?hr, "shell icon STA CoInitializeEx failed");
        return;
    }
    while let Ok((source, reply)) = rx.recv() {
        let _ = reply.send(extract(&source));
    }
}

/// 在 STA 线程上提取 `path` 的图标并编码为 PNG；超时、线程不可用或取不到都返回 `None`。
pub(super) fn extract_icon_png(path: &Path) -> Option<Vec<u8>> {
    let source = icon_source(path, path.is_dir());
    let (reply_tx, reply_rx) = mpsc::channel();
    sta_queue()?.send((source, reply_tx)).ok()?;
    reply_rx.recv_timeout(ICON_TIMEOUT).ok().flatten()
}

fn extract(source: &IconSource) -> Option<Vec<u8>> {
    use windows::Win32::UI::WindowsAndMessaging::DestroyIcon;

    let hicon = match source {
        IconSource::Executable(path) => {
            // App Execution Alias（如 WindowsApps\wt.exe）没有可读资源，退回按类型取。
            executable_icon(path).or_else(|| type_icon(path.as_os_str(), false))
        }
        IconSource::Folder => type_icon(OsString::new().as_os_str(), true),
        IconSource::FileType(name) => type_icon(name, false),
    }?;
    let png = icon_handle_to_png(hicon);
    // SAFETY: 句柄由本模块的提取调用创建，这里只销毁一次。
    unsafe {
        let _ = DestroyIcon(hicon);
    }
    png
}

fn to_wide(value: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value.encode_wide().chain(std::iter::once(0)).collect()
}

fn executable_icon(path: &Path) -> Option<windows::Win32::UI::WindowsAndMessaging::HICON> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ExtractIconExW;
    use windows::Win32::UI::WindowsAndMessaging::HICON;

    let wide = to_wide(path.as_os_str());
    let mut large = HICON::default();
    // SAFETY: `wide` 以 0 结尾且存活到调用结束；只取 1 个大图标写入 `large`。
    let count = unsafe { ExtractIconExW(PCWSTR(wide.as_ptr()), 0, Some(&mut large), None, 1) };
    (count > 0 && !large.is_invalid()).then_some(large)
}

fn type_icon(
    name: &std::ffi::OsStr,
    is_dir: bool,
) -> Option<windows::Win32::UI::WindowsAndMessaging::HICON> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL};
    use windows::Win32::UI::Shell::{
        SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_USEFILEATTRIBUTES,
    };

    let wide = to_wide(name);
    let attributes = if is_dir {
        FILE_ATTRIBUTE_DIRECTORY
    } else {
        FILE_ATTRIBUTE_NORMAL
    };
    let mut file_info = SHFILEINFOW::default();
    // SAFETY: `wide` 以 0 结尾且存活到调用结束；输出缓冲大小与结构体一致；
    // SHGFI_USEFILEATTRIBUTES 下 shell 不访问真实文件。
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            attributes,
            Some(&mut file_info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON | SHGFI_USEFILEATTRIBUTES,
        )
    };
    (ok != 0 && !file_info.hIcon.is_invalid()).then_some(file_info.hIcon)
}

pub(super) fn icon_handle_to_png(
    hicon: windows::Win32::UI::WindowsAndMessaging::HICON,
) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetIconInfo, ICONINFO};

    let mut info = ICONINFO::default();
    // SAFETY: `hicon` 是有效图标句柄；`info` 由 API 填写。
    unsafe { GetIconInfo(hicon, &mut info) }.ok()?;

    let png = (|| -> Option<Vec<u8>> {
        let mut bitmap = BITMAP::default();
        // SAFETY: 输出缓冲大小与 `BITMAP` 一致，`bitmap` 由 API 填写。
        let got = unsafe {
            GetObjectW(
                HGDIOBJ(info.hbmColor.0),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut bitmap as *mut _ as *mut c_void),
            )
        };
        if got == 0 || bitmap.bmWidth <= 0 || bitmap.bmHeight <= 0 {
            return None;
        }
        let (width, height) = (bitmap.bmWidth, bitmap.bmHeight);
        // SAFETY: 标准 GDI 调用；DC 与像素缓冲在本次调用内有效。
        unsafe {
            let dc = GetDC(None);
            if dc.is_invalid() {
                return None;
            }
            let mut header = BITMAPINFO {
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
            let mut pixels = vec![0u8; width as usize * height as usize * 4];
            let lines = GetDIBits(
                dc,
                info.hbmColor,
                0,
                height as u32,
                Some(pixels.as_mut_ptr().cast()),
                &mut header,
                DIB_RGB_COLORS,
            );
            let _ = ReleaseDC(None, dc);
            if lines == 0 {
                return None;
            }
            // GDI 给的是 BGRA；32bpp 图标自带 alpha，必须保留——强行写死不透明会把
            // 透明底渲染成黑/白方块。少数老图标（alpha 全 0）才退回不透明。
            for px in pixels.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
            if !pixels.chunks_exact(4).any(|px| px[3] != 0) {
                for px in pixels.chunks_exact_mut(4) {
                    px[3] = 0xFF;
                }
            }
            let image = image::RgbaImage::from_raw(width as u32, height as u32, pixels)?;
            let mut out = Vec::new();
            image
                .write_to(
                    &mut std::io::Cursor::new(&mut out),
                    image::ImageOutputFormat::Png,
                )
                .ok()?;
            Some(out)
        }
    })();

    // SAFETY: `GetIconInfo` 分配的两张位图由调用方释放，只在这里释放一次。
    unsafe {
        if !info.hbmColor.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
        }
        if !info.hbmMask.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
        }
    }
    png
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executables_read_embedded_resources_case_insensitively() {
        let path = Path::new("C:/Apps/Code.EXE");
        assert_eq!(
            icon_source(path, false),
            IconSource::Executable(path.to_path_buf())
        );
    }

    #[test]
    fn directories_use_generic_folder_icon() {
        assert_eq!(
            icon_source(Path::new("D:/work/repo"), true),
            IconSource::Folder
        );
    }

    #[test]
    fn other_files_only_pass_file_name_to_shell() {
        assert_eq!(
            icon_source(Path::new("D:/work/report.docx"), false),
            IconSource::FileType("report.docx".into())
        );
        assert_eq!(
            icon_source(Path::new("D:/work/Makefile"), false),
            IconSource::FileType("Makefile".into())
        );
    }

    #[test]
    fn extracts_icons_on_sta_thread() {
        let windir = std::env::var_os("WINDIR").expect("WINDIR");
        let explorer = PathBuf::from(windir).join("explorer.exe");
        let png = extract_icon_png(&explorer).expect("explorer icon");
        assert!(png.starts_with(b"\x89PNG"));
        assert!(extract_icon_png(Path::new("Z:/stabledge-missing/notes.txt")).is_some());
        assert!(extract_icon_png(&std::env::temp_dir()).is_some());
    }
}
