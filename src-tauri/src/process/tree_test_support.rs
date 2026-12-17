//! 进程树测试的公共夹具（仅 Windows 测试）：可识别的孙进程、按 PID 观察与清理。
//!
//! 孙进程用复制到临时目录、文件名唯一的 `PING.EXE`，只为在进程快照里认出**本测试**
//! 起的那一个拿到 PID；之后的存活判断与清理一律走 PID 打开的句柄，绝不按名字结束进程。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

/// 孙进程 ping 的次数：约等于秒数，远长于任何一条用例，确保「还活着」只因没被结束。
pub(crate) const PROBE_PING_COUNT: &str = "60";
/// 等孙进程出现在进程快照里的上限。
pub(crate) const PROBE_APPEAR_TIMEOUT: Duration = Duration::from_secs(10);
/// 断言孙进程已被结束时最多等多久（TerminateJobObject 是异步生效的）。
pub(crate) const PROBE_GONE_TIMEOUT: Duration = Duration::from_secs(5);
/// 断言孙进程仍存活时观察多久。
pub(crate) const PROBE_ALIVE_WINDOW: Duration = Duration::from_millis(500);
const PROBE_POLL_INTERVAL: Duration = Duration::from_millis(50);
const PROBE_CLEANUP_EXIT_CODE: u32 = 1;
const SYSTEM_PING: &str = r"C:\Windows\System32\PING.EXE";
const SNAPSHOT_ALL_PROCESSES: u32 = 0;

static PROBE_SEQ: AtomicU32 = AtomicU32::new(0);

/// 一个文件名唯一的 ping 副本。
pub(crate) struct ProbeExe {
    _dir: tempfile::TempDir,
    pub(crate) path: PathBuf,
    pub(crate) file_name: String,
}

impl ProbeExe {
    pub(crate) fn new(tag: &str) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let seq = PROBE_SEQ.fetch_add(1, Ordering::SeqCst);
        let file_name = format!("probe-{tag}-{}-{seq}.exe", std::process::id());
        let path = dir.path().join(&file_name);
        std::fs::copy(Path::new(SYSTEM_PING), &path).expect("copy ping");
        Self {
            _dir: dir,
            path,
            file_name,
        }
    }

    /// 等本副本的进程出现，按 PID 打开句柄（打开后 PID 不会被复用）。
    pub(crate) async fn wait_spawned(&self) -> ProbeProcess {
        let deadline = Instant::now() + PROBE_APPEAR_TIMEOUT;
        loop {
            if let Some(pid) = find_pid(&self.file_name) {
                if let Some(process) = ProbeProcess::open(pid) {
                    return process;
                }
            }
            assert!(Instant::now() < deadline, "孙进程没有出现");
            tokio::time::sleep(PROBE_POLL_INTERVAL).await;
        }
    }
}

/// 按 PID 打开的孙进程句柄；drop 时按句柄结束它（若还活着），测试不留残留。
pub(crate) struct ProbeProcess {
    handle: HANDLE,
    pub(crate) pid: u32,
}

impl ProbeProcess {
    fn open(pid: u32) -> Option<Self> {
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, 0, pid) };
        if handle.is_null() {
            return None;
        }
        Some(Self { handle, pid })
    }

    fn exited_within(&self, window: Duration) -> bool {
        let millis = u32::try_from(window.as_millis()).unwrap_or(u32::MAX);
        unsafe { WaitForSingleObject(self.handle, millis) == WAIT_OBJECT_0 }
    }

    pub(crate) fn assert_gone(&self) {
        assert!(
            self.exited_within(PROBE_GONE_TIMEOUT),
            "孙进程 {} 仍在运行",
            self.pid
        );
    }

    pub(crate) fn assert_alive(&self) {
        assert!(
            !self.exited_within(PROBE_ALIVE_WINDOW),
            "孙进程 {} 不应被结束",
            self.pid
        );
    }
}

impl Drop for ProbeProcess {
    fn drop(&mut self) {
        unsafe {
            TerminateProcess(self.handle, PROBE_CLEANUP_EXIT_CODE);
            CloseHandle(self.handle);
        }
    }
}

fn find_pid(file_name: &str) -> Option<u32> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, SNAPSHOT_ALL_PROCESSES) };
    if snapshot == INVALID_HANDLE_VALUE {
        return None;
    }
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut found = None;
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
    while more && found.is_none() {
        let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(0);
        let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
        if name.eq_ignore_ascii_case(file_name) {
            found = Some(entry.th32ProcessID);
        }
        more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
    }
    unsafe {
        CloseHandle(snapshot);
    }
    found
}
