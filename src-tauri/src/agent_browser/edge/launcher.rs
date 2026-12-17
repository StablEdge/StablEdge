//! 用 `CreateProcessW` 拉起 Edge，并把两条 CDP 管道作为 CRT 文件描述符 3 / 4 交给它。
//!
//! Chromium 的 `--remote-debugging-pipe` 从 fd 3 读、往 fd 4 写（`content/browser/devtools/
//! devtools_agent_host_impl.cc` 的 `kReadFD` / `kWriteFD`，Windows 上经 `_get_osfhandle` 取回
//! 句柄）。Windows 没有「fd 继承」，CRT 约定由父进程在 `STARTUPINFO.lpReserved2` /
//! `cbReserved2` 里放一块「句柄表」，子进程的 UCRT 启动时（`lowio/ioinit.cpp`
//! `initialize_inherited_file_handles_nolock`）据此重建 fd 表——Node / libuv 给子进程传额外
//! stdio（Puppeteer、Playwright 在 Windows 上走管道模式）用的就是这套格式。
//!
//! 继承范围用 `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 限定为白名单：两条管道的 Edge 端，加上
//! stdin/stdout（`NUL`）与 stderr（日志文件）。宿主其余句柄即使标了可继承也不会漏给 Edge。

use super::child::EdgeChild;
use crate::process::windows_job::KillOnDropJob;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT};
use windows::Win32::System::Pipes::CreatePipe;
use windows::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList, ResumeThread,
    TerminateProcess, UpdateProcThreadAttribute, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW,
};

/// UCRT lowio 句柄标志（ucrt `inc/corecrt_internal_lowio.h`）。
pub(super) const CRT_FOPEN: u8 = 0x01;
pub(super) const CRT_FPIPE: u8 = 0x08;
pub(super) const CRT_FDEV: u8 = 0x40;
/// CRT 句柄表的项数：fd 0/1/2 + Chromium 约定的 fd 3（读）/ 4（写）。
pub(super) const CRT_FD_COUNT: usize = 5;
/// 管道缓冲建议值；整页截图动辄数 MB，加大能少几次读写线程的往返。
const PIPE_BUFFER_BYTES: u32 = 1024 * 1024;
/// 属性表里只有一个属性：句柄白名单。
const ATTRIBUTE_COUNT: u32 = 1;
/// `ResumeThread` 失败时的返回值（`(DWORD)-1`）。
const RESUME_FAILED: u32 = u32::MAX;
/// 启动中途放弃时给 `TerminateProcess` 的退出码。
const ABORTED_EXIT_CODE: u32 = 1;
const NULL_DEVICE: &str = "NUL";

/// 拉起成功的 Edge：进程、可选的 Job、宿主侧管道两端。
pub struct SpawnedEdge {
    pub child: EdgeChild,
    /// Kill-on-close Job；创建或收编失败时为 `None`，退回 [`EdgeChild`] 的 drop 终止。
    pub job: Option<KillOnDropJob>,
    /// 宿主写、Edge 从 fd 3 读。
    pub to_browser: File,
    /// Edge 往 fd 4 写、宿主读。
    pub from_browser: File,
}

/// 以挂起状态创建 Edge → 收进 Job → 恢复主线程。挂起保证进程跑第一行代码之前就在 Job 里，
/// 它派生的渲染进程自然也在。
pub fn spawn_with_pipes(
    exe: &Path,
    args: &[String],
    stderr: Option<File>,
) -> io::Result<SpawnedEdge> {
    let (browser_reads, host_writes) = anonymous_pipe()?;
    let (host_reads, browser_writes) = anonymous_pipe()?;
    let null = OpenOptions::new()
        .read(true)
        .write(true)
        .open(NULL_DEVICE)?;
    let null_handle = null.as_raw_handle() as isize;
    let (stderr_handle, stderr_flags) = match &stderr {
        Some(file) => (file.as_raw_handle() as isize, CRT_FOPEN),
        None => (null_handle, CRT_FOPEN | CRT_FDEV),
    };
    let fds: [(u8, isize); CRT_FD_COUNT] = [
        (CRT_FOPEN | CRT_FDEV, null_handle),
        (CRT_FOPEN | CRT_FDEV, null_handle),
        (stderr_flags, stderr_handle),
        (
            CRT_FOPEN | CRT_FPIPE,
            browser_reads.as_raw_handle() as isize,
        ),
        (
            CRT_FOPEN | CRT_FPIPE,
            browser_writes.as_raw_handle() as isize,
        ),
    ];
    let mut crt_block = crt_stdio_block(&fds);
    let inherit = inherit_list(&fds);
    for handle in &inherit {
        unsafe { SetHandleInformation(*handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT) }
            .map_err(io::Error::other)?;
    }
    let attributes = HandleListAttribute::new(inherit)?;

    let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = HANDLE(null.as_raw_handle());
    startup.StartupInfo.hStdOutput = HANDLE(null.as_raw_handle());
    startup.StartupInfo.hStdError = HANDLE(stderr_handle as _);
    startup.StartupInfo.cbReserved2 = u16::try_from(crt_block.len())
        .map_err(|_| io::Error::other("CRT handle block too large"))?;
    startup.StartupInfo.lpReserved2 = crt_block.as_mut_ptr();
    startup.lpAttributeList = attributes.list;

    let exe_wide = to_wide(exe.as_os_str());
    let mut command_line = to_wide(std::ffi::OsStr::new(&command_line(exe, args)));
    let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    unsafe {
        CreateProcessW(
            PCWSTR(exe_wide.as_ptr()),
            Some(PWSTR(command_line.as_mut_ptr())),
            None,
            None,
            true,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_SUSPENDED,
            None,
            PCWSTR::null(),
            &startup as *const STARTUPINFOEXW as *const STARTUPINFOW,
            &mut info,
        )
    }
    .map_err(io::Error::other)?;
    // 先接管两个句柄，后续任何一步失败都由 Drop 关闭。
    let process = unsafe { OwnedHandle::from_raw_handle(info.hProcess.0) };
    let thread = unsafe { OwnedHandle::from_raw_handle(info.hThread.0) };
    // Edge 端的副本必须立刻关掉：只要宿主还握着它们，Edge 退出后读线程就等不到 EOF。
    drop((browser_reads, browser_writes, null, stderr, attributes));

    let job = attach_job(&process, info.dwProcessId);
    if unsafe { ResumeThread(HANDLE(thread.as_raw_handle())) } == RESUME_FAILED {
        let error = io::Error::last_os_error();
        let _ = unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), ABORTED_EXIT_CODE) };
        return Err(error);
    }
    Ok(SpawnedEdge {
        child: EdgeChild::new(process, info.dwProcessId),
        job,
        to_browser: File::from(host_writes),
        from_browser: File::from(host_reads),
    })
}

fn attach_job(process: &OwnedHandle, pid: u32) -> Option<KillOnDropJob> {
    let attached = KillOnDropJob::create(0).and_then(|job| {
        job.assign_handle(process.as_raw_handle())?;
        Ok(job)
    });
    match attached {
        Ok(job) => Some(job),
        Err(error) => {
            tracing::warn!(
                target: "stabledge::agent_browser",
                pid,
                %error,
                "attach Edge to job object failed; relying on terminate-on-drop"
            );
            None
        }
    }
}

/// 一对同步匿名管道（不可继承；需要交给 Edge 的那一端稍后单独打开继承位）。
fn anonymous_pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let mut read = HANDLE::default();
    let mut write = HANDLE::default();
    unsafe { CreatePipe(&mut read, &mut write, None, PIPE_BUFFER_BYTES) }
        .map_err(io::Error::other)?;
    Ok(unsafe {
        (
            OwnedHandle::from_raw_handle(read.0),
            OwnedHandle::from_raw_handle(write.0),
        )
    })
}

/// 构造 CRT 句柄表：`int 项数` + 每项 1 字节标志 + 每项一个指针宽的句柄（紧排、不对齐）。
pub(super) fn crt_stdio_block(fds: &[(u8, isize)]) -> Vec<u8> {
    let count = i32::try_from(fds.len()).unwrap_or(i32::MAX);
    let mut block = Vec::with_capacity(
        std::mem::size_of::<i32>() + fds.len() * (1 + std::mem::size_of::<isize>()),
    );
    block.extend_from_slice(&count.to_ne_bytes());
    block.extend(fds.iter().map(|(flags, _)| *flags));
    for (_, handle) in fds {
        block.extend_from_slice(&handle.to_ne_bytes());
    }
    block
}

/// 白名单去重：同一句柄出现两次（stdin / stdout 共用 `NUL`）时 `UpdateProcThreadAttribute`
/// 会拒绝整张表。
pub(super) fn inherit_list(fds: &[(u8, isize)]) -> Vec<HANDLE> {
    let mut seen: Vec<isize> = Vec::with_capacity(fds.len());
    for (_, handle) in fds {
        if !seen.contains(handle) {
            seen.push(*handle);
        }
    }
    seen.into_iter().map(|h| HANDLE(h as _)).collect()
}

/// `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 属性表。句柄数组必须活到 `CreateProcessW` 返回之后。
struct HandleListAttribute {
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _storage: Vec<usize>,
    handles: Vec<HANDLE>,
}

impl HandleListAttribute {
    fn new(handles: Vec<HANDLE>) -> io::Result<Self> {
        let mut size = 0usize;
        // 第一次调用只为取所需大小，按约定返回 ERROR_INSUFFICIENT_BUFFER。
        let _ =
            unsafe { InitializeProcThreadAttributeList(None, ATTRIBUTE_COUNT, None, &mut size) };
        let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let list = LPPROC_THREAD_ATTRIBUTE_LIST(storage.as_mut_ptr().cast());
        unsafe { InitializeProcThreadAttributeList(Some(list), ATTRIBUTE_COUNT, None, &mut size) }
            .map_err(io::Error::other)?;
        let attribute = Self {
            list,
            _storage: storage,
            handles,
        };
        unsafe {
            UpdateProcThreadAttribute(
                attribute.list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                Some(attribute.handles.as_ptr().cast()),
                std::mem::size_of_val(attribute.handles.as_slice()),
                None,
                None,
            )
        }
        .map_err(io::Error::other)?;
        Ok(attribute)
    }
}

impl Drop for HandleListAttribute {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.list) };
    }
}

fn to_wide(value: &std::ffi::OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

/// 拼 `lpCommandLine`：argv[0] 是程序路径（路径里不会有引号，整体加引号即可），其余参数按
/// MSVC CRT 的解析规则转义。
pub(super) fn command_line(exe: &Path, args: &[String]) -> String {
    let mut line = format!("\"{}\"", exe.display());
    for arg in args {
        line.push(' ');
        line.push_str(&quote_arg(arg));
    }
    line
}

/// MSVC CRT / `CommandLineToArgvW` 规则：引号前的反斜杠要加倍再转义引号；参数末尾的反斜杠在
/// 加了外层引号时也要加倍，否则会把收尾引号吃掉。
pub(super) fn quote_arg(arg: &str) -> String {
    const NEEDS_QUOTES: [char; 4] = [' ', '\t', '\n', '"'];
    if !arg.is_empty() && !arg.contains(NEEDS_QUOTES) {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n('\\', backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
    out
}

#[cfg(test)]
#[path = "launcher_tests.rs"]
mod tests;
