//! 「选择其他应用…」的 Windows 实现（仅 Windows 编译）。
//!
//! - 枚举：`SHAssocEnumHandlers(.ext, ASSOC_FILTER_RECOMMENDED)`，取 `IAssocHandler` 的
//!   程序标识（`GetName`：程序路径或应用标识）、显示名、图标位置；系统默认程序按
//!   `AssocQueryStringW(ASSOCSTR_EXECUTABLE)` 比对。
//! - 打开：同一次枚举里找到 token 对应的 `IAssocHandler`，用 `Invoke` 走系统注册的
//!   启动方式，不自己拼命令行。
//! - 兜底：`SHOpenWithDialog(OAIF_EXEC | OAIF_HIDE_REGISTRATION)`，选完直接打开、不改关联。
//!
//! 枚举与打开串行跑在一条专用 STA 线程上（与 `shell_icon` 同理：shell 要求 COM 已初始化，
//! 第三方注册项写坏的状态也只影响这条线程）；对话框是模态的，另起线程，不堵枚举。

use super::open_handlers::{select_by_token, HandlerCandidate};
use std::ffi::{c_void, OsStr};
use std::path::Path;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::ERROR_CANCELLED;
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, IDataObject, COINIT_APARTMENTTHREADED,
    COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::UI::Shell::{
    AssocQueryStringW, BHID_DataObject, IAssocHandler, IShellItem, SHAssocEnumHandlers,
    SHCreateItemFromParsingName, SHOpenWithDialog, ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE,
    ASSOC_FILTER_RECOMMENDED, OAIF_EXEC, OAIF_HIDE_REGISTRATION, OPENASINFO, OPEN_AS_INFO_FLAGS,
};

const STA_THREAD_NAME: &str = "stabledge-open-handlers";
const DIALOG_THREAD_NAME: &str = "stabledge-open-with-dialog";
/// 单次枚举 / 打开的等待上限；超时只放弃本次结果，STA 线程继续处理后续请求。
const JOB_TIMEOUT: Duration = Duration::from_secs(15);
/// 候选数量上限，防止异常注册表把菜单撑爆。
const MAX_HANDLERS: usize = 32;
/// `AssocQueryStringW` 输出缓冲（字符数）。
const ASSOC_BUFFER_CHARS: u32 = 1024;
/// 程序标识与显示名之间的分隔符（不会出现在路径或显示名里）。
const IDENTITY_SEPARATOR: char = '\u{1f}';

/// 在 STA 线程上执行的一项工作（结果由闭包自己经通道送回）。
type Job = Box<dyn FnOnce() + Send>;

static STA_QUEUE: OnceLock<Option<Mutex<Sender<Job>>>> = OnceLock::new();

fn sta_queue() -> Result<Sender<Job>, String> {
    let queue = STA_QUEUE.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        let spawned = std::thread::Builder::new()
            .name(STA_THREAD_NAME.into())
            .spawn(move || run_sta_worker(rx));
        match spawned {
            Ok(_) => Some(Mutex::new(tx)),
            Err(error) => {
                tracing::warn!(%error, "open handlers STA thread spawn failed");
                None
            }
        }
    });
    let sender = queue
        .as_ref()
        .ok_or_else(|| "open handlers thread unavailable".to_string())?;
    let guard = match sender.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    Ok(guard.clone())
}

fn run_sta_worker(rx: mpsc::Receiver<Job>) {
    // SAFETY: 本线程专用于 shell 调用，初始化一次后终生保持 STA，不再 CoUninitialize。
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if hr.is_err() {
        tracing::warn!(?hr, "open handlers STA CoInitializeEx failed");
        return;
    }
    while let Ok(job) = rx.recv() {
        job();
    }
}

/// 把 `work` 交给 STA 线程执行并等待结果。
fn run_on_sta<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (reply, rx) = mpsc::channel();
    let job: Job = Box::new(move || {
        let _ = reply.send(work());
    });
    sta_queue()?.send(job).map_err(|e| e.to_string())?;
    rx.recv_timeout(JOB_TIMEOUT)
        .map_err(|_| "open handlers request timed out".to_string())?
}

pub(super) fn list(ext: &str) -> Result<Vec<HandlerCandidate>, String> {
    let ext = ext.to_string();
    run_on_sta(move || Ok(enumerate(&ext)?.into_iter().map(|(_, c)| c).collect()))
}

pub(super) fn open(path: &Path, ext: &str, token: &str) -> Result<bool, String> {
    let (path, ext, token) = (path.to_path_buf(), ext.to_string(), token.to_string());
    run_on_sta(move || open_on_sta(&path, &ext, &token))
}

/// 重新枚举并核对 token，命中才 `Invoke`；未命中返回 `Ok(false)`。
fn open_on_sta(path: &Path, ext: &str, token: &str) -> Result<bool, String> {
    let (handlers, candidates): (Vec<_>, Vec<_>) = enumerate(ext)?.into_iter().unzip();
    let Some(index) = select_by_token(&candidates, token) else {
        return Ok(false);
    };
    invoke(&handlers[index], path)?;
    Ok(true)
}

fn to_wide(value: &OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value.encode_wide().chain(std::iter::once(0)).collect()
}

/// 取出 shell 用 CoTaskMemAlloc 分配的字符串并释放。
fn take_string(value: PWSTR) -> Option<String> {
    if value.is_null() {
        return None;
    }
    // SAFETY: `value` 由 shell 分配、以 0 结尾；读完只释放一次。
    let text = unsafe { value.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(value.0 as *const c_void)) };
    text.filter(|s| !s.trim().is_empty())
}

fn default_executable(dotted: &[u16]) -> Option<String> {
    let mut len = ASSOC_BUFFER_CHARS;
    let mut buffer = vec![0u16; len as usize];
    // SAFETY: `dotted` 以 0 结尾；输出缓冲长度与 `len` 一致。
    let hr = unsafe {
        AssocQueryStringW(
            ASSOCF_INIT_IGNOREUNKNOWN,
            ASSOCSTR_EXECUTABLE,
            PCWSTR(dotted.as_ptr()),
            PCWSTR::null(),
            Some(PWSTR(buffer.as_mut_ptr())),
            &mut len,
        )
    };
    if hr.is_err() {
        return None;
    }
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end])).filter(|s| !s.is_empty())
}

fn enumerate(ext: &str) -> Result<Vec<(IAssocHandler, HandlerCandidate)>, String> {
    let dotted = to_wide(OsStr::new(&format!(".{ext}")));
    let default_exe = default_executable(&dotted);
    // SAFETY: `dotted` 以 0 结尾且存活到调用结束。
    let handlers =
        unsafe { SHAssocEnumHandlers(PCWSTR(dotted.as_ptr()), ASSOC_FILTER_RECOMMENDED) }
            .map_err(|e| format!("SHAssocEnumHandlers: {e}"))?;
    let mut out: Vec<(IAssocHandler, HandlerCandidate)> = Vec::new();
    while out.len() < MAX_HANDLERS {
        let mut slot: [Option<IAssocHandler>; 1] = [None];
        let mut fetched = 0u32;
        // SAFETY: 输出数组与计数由本函数持有；S_FALSE（取完）也算成功。
        unsafe { handlers.Next(&mut slot, Some(&mut fetched as *mut u32)) }
            .map_err(|e| format!("IEnumAssocHandlers::Next: {e}"))?;
        let Some(handler) = slot[0].take().filter(|_| fetched > 0) else {
            break;
        };
        // SAFETY: 标准 COM 调用，返回的字符串由 `take_string` 释放。
        let Some(program) = unsafe { handler.GetName() }.ok().and_then(take_string) else {
            continue;
        };
        let name = unsafe { handler.GetUIName() }
            .ok()
            .and_then(take_string)
            .unwrap_or_else(|| program_stem(&program));
        let is_default = default_exe
            .as_deref()
            .is_some_and(|exe| exe.eq_ignore_ascii_case(&program));
        let icon = handler_icon(&handler, &program);
        let candidate = HandlerCandidate {
            identity: format!("{program}{IDENTITY_SEPARATOR}{name}"),
            name,
            icon,
            is_default,
        };
        if out
            .iter()
            .all(|(_, seen)| seen.identity != candidate.identity)
        {
            out.push((handler, candidate));
        }
    }
    Ok(out)
}

fn program_stem(program: &str) -> String {
    Path::new(program)
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| program.to_string())
}

fn handler_icon(handler: &IAssocHandler, program: &str) -> Option<String> {
    let mut location = PWSTR::null();
    let mut index = 0i32;
    // SAFETY: 输出参数由本函数持有，字符串由 `take_string` 释放。
    let located = unsafe { handler.GetIconLocation(&mut location, &mut index) }.is_ok();
    let from_location = located
        .then(|| take_string(location))
        .flatten()
        .and_then(|path| resource_icon_png(Path::new(&path), index));
    from_location
        .or_else(|| resource_icon_png(Path::new(program), 0))
        .map(super::system_app::png_data_url)
}

/// 读图标资源（`path` 中第 `index` 个，负数为资源 ID）并编码为 PNG。
fn resource_icon_png(path: &Path, index: i32) -> Option<Vec<u8>> {
    use windows::Win32::UI::Shell::ExtractIconExW;
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, HICON};

    let wide = to_wide(path.as_os_str());
    let mut large = HICON::default();
    // SAFETY: `wide` 以 0 结尾且存活到调用结束；只取 1 个大图标写入 `large`。
    let count = unsafe { ExtractIconExW(PCWSTR(wide.as_ptr()), index, Some(&mut large), None, 1) };
    if count == 0 || large.is_invalid() {
        return None;
    }
    let png = super::shell_icon::icon_handle_to_png(large);
    // SAFETY: 句柄由上面的提取调用创建，这里只销毁一次。
    unsafe {
        let _ = DestroyIcon(large);
    }
    png
}

fn invoke(handler: &IAssocHandler, path: &Path) -> Result<(), String> {
    let wide = to_wide(path.as_os_str());
    // SAFETY: `wide` 以 0 结尾且存活到调用结束；COM 已在本线程初始化。
    let item: IShellItem =
        unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None::<&IBindCtx>) }
            .map_err(|e| format!("SHCreateItemFromParsingName: {e}"))?;
    let data: IDataObject = unsafe { item.BindToHandler(None::<&IBindCtx>, &BHID_DataObject) }
        .map_err(|e| format!("BindToHandler: {e}"))?;
    unsafe { handler.Invoke(&data) }.map_err(|e| format!("IAssocHandler::Invoke: {e}"))
}

/// 系统「打开方式」对话框；用户取消返回 `Ok(false)`。
pub(super) fn dialog(path: &Path) -> Result<bool, String> {
    let path = path.to_path_buf();
    let (reply, rx) = mpsc::channel::<Result<bool, String>>();
    std::thread::Builder::new()
        .name(DIALOG_THREAD_NAME.into())
        .spawn(move || {
            // SAFETY: 本线程只用来跑一次模态对话框，结束前 CoUninitialize。
            let hr =
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
            if hr.is_err() {
                let _ = reply.send(Err(format!("CoInitializeEx: {hr:?}")));
                return;
            }
            let wide = to_wide(path.as_os_str());
            let info = OPENASINFO {
                pcszFile: PCWSTR(wide.as_ptr()),
                pcszClass: PCWSTR::null(),
                oaifInFlags: OPEN_AS_INFO_FLAGS(OAIF_EXEC.0 | OAIF_HIDE_REGISTRATION.0),
            };
            // SAFETY: `info` 与 `wide` 存活到调用结束。
            let result = unsafe { SHOpenWithDialog(None, &info) };
            unsafe { CoUninitialize() };
            let _ = reply.send(match result {
                Ok(()) => Ok(true),
                Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => Ok(false),
                Err(error) => Err(format!("SHOpenWithDialog: {error}")),
            });
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}
