//! Edge 启动失败的现场诊断：往 host.log 写一行 `Edge launch failure diagnosis`。
//!
//! 管道断开、退出码属于「移交」类（0 / 21）时，根因要靠现场判断：旧壳是不是拉起了别的进程
//! （父子关系、exe 路径）、当时有没有 EdgeUpdate 在跑（`setup.exe` / `MicrosoftEdgeUpdate.exe`）。
//! 这里只读、限时，任何一步失败都只是少几个字段，不影响启动主流程。

use super::install_probe;
use super::launch_plan::LaunchFailure;
use super::pending_update::UpdateEvidence;
use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::time::Duration;

/// 拍进程快照（含查 exe 路径）的总时限；在阻塞线程里做，超时就放弃。
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(1);
/// 进程树和更新进程各最多记多少个，防止日志行失控。
const MAX_LISTED_PROCESSES: usize = 32;
/// 当时在跑就值得记下的更新相关进程（不分大小写）。
pub const UPDATER_EXE_NAMES: &[&str] = &["setup.exe", "MicrosoftEdgeUpdate.exe"];
/// 摘要里各进程之间的分隔符。
const ENTRY_SEPARATOR: &str = "; ";

/// 快照里的一个进程。`path` 只给挑出来的进程查，查不到为 `None`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub path: Option<String>,
}

impl ProcessEntry {
    fn describe(&self) -> String {
        let image = self.path.as_deref().unwrap_or(&self.name);
        format!("pid={} ppid={} {image}", self.pid, self.parent_pid)
    }
}

/// 移交类失败那一刻的进程现场。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProcessSnapshot {
    /// Edge 主进程的全部后代（按父 PID 逐层追）。
    pub tree: Vec<ProcessEntry>,
    /// 当时在跑的更新相关进程。
    pub updaters: Vec<ProcessEntry>,
    /// 首次启动的 Job 里还活着的进程数（含不在父子链上的）。
    pub job_active_processes: Option<u32>,
}

impl ProcessSnapshot {
    pub fn tree_summary(&self) -> String {
        summarize(&self.tree)
    }

    pub fn updaters_summary(&self) -> String {
        summarize(&self.updaters)
    }
}

fn summarize(entries: &[ProcessEntry]) -> String {
    entries
        .iter()
        .map(ProcessEntry::describe)
        .collect::<Vec<_>>()
        .join(ENTRY_SEPARATOR)
}

/// 拍快照：`root_pid` 的后代 + 更新相关进程。只读、限时；失败或超时为 `None`。
pub async fn capture(root_pid: u32, job_active_processes: Option<u32>) -> Option<ProcessSnapshot> {
    let task = tokio::task::spawn_blocking(move || {
        let mut snapshot = select(root_pid, &win::list_processes()?);
        for entry in snapshot.tree.iter_mut().chain(snapshot.updaters.iter_mut()) {
            entry.path = win::image_path(entry.pid);
        }
        Some(snapshot)
    });
    let mut snapshot = tokio::time::timeout(SNAPSHOT_TIMEOUT, task)
        .await
        .ok()?
        .ok()??;
    snapshot.job_active_processes = job_active_processes;
    Some(snapshot)
}

/// 从全量进程表里挑出 `root_pid` 的后代与更新相关进程（纯函数）。
///
/// 进程表里的父 PID 可能指向已退出、PID 被复用的进程，所以按「见过就不再进」防环。
pub fn select(root_pid: u32, entries: &[ProcessEntry]) -> ProcessSnapshot {
    let mut tree = Vec::new();
    let mut seen = HashSet::from([root_pid]);
    let mut queue = VecDeque::from([root_pid]);
    'walk: while let Some(parent) = queue.pop_front() {
        for entry in entries.iter().filter(|e| e.parent_pid == parent) {
            if !seen.insert(entry.pid) {
                continue;
            }
            if tree.len() >= MAX_LISTED_PROCESSES {
                break 'walk;
            }
            tree.push(entry.clone());
            queue.push_back(entry.pid);
        }
    }
    let updaters = entries
        .iter()
        .filter(|e| {
            UPDATER_EXE_NAMES
                .iter()
                .any(|name| e.name.eq_ignore_ascii_case(name))
        })
        .take(MAX_LISTED_PROCESSES)
        .cloned()
        .collect();
    ProcessSnapshot {
        tree,
        updaters,
        job_active_processes: None,
    }
}

/// 启动失败时往 host.log 写一行结构化诊断：退出码、是否挂起、注册表证据、实际用的 exe 及其
/// 文件版本，移交类失败再加进程现场。拿不到的字段（`None`）不出现在日志里。
pub fn log_launch_failure(exe: &Path, failure: &LaunchFailure, evidence: &UpdateEvidence) {
    let exe_version = install_probe::exe_file_version(exe);
    let snapshot = failure.snapshot();
    let edge_tree = snapshot.map(ProcessSnapshot::tree_summary);
    let updaters = snapshot.map(ProcessSnapshot::updaters_summary);
    tracing::error!(
        target: "stabledge::agent_browser",
        exit_code = failure.exit_code(),
        handoff = failure.is_handoff(),
        pending = evidence.is_pending(),
        pv = evidence.pv.as_deref(),
        opv = evidence.opv.as_deref(),
        cmd_has_rename = evidence.cmd_has_rename,
        new_exe_present = evidence.new_exe_present,
        deleting_dir_present = evidence.deleting_dir_present,
        versioned_exe_available = evidence.versioned_exe.is_some(),
        exe = %exe.display(),
        exe_version = exe_version.as_deref(),
        edge_tree = edge_tree.as_deref(),
        job_active_processes = snapshot.and_then(|s| s.job_active_processes),
        updaters_running = snapshot.map(|s| !s.updaters.is_empty()),
        updaters = updaters.as_deref(),
        "Edge launch failure diagnosis"
    );
}

// 非 Windows 没有 Toolhelp 进程快照：拍不到就是 `None`（mac 分支，保护清单 §62）。
#[cfg(not(windows))]
mod win {
    use super::ProcessEntry;

    pub(super) fn list_processes() -> Option<Vec<ProcessEntry>> {
        None
    }

    pub(super) fn image_path(_pid: u32) -> Option<String> {
        None
    }
}

#[cfg(windows)]
mod win {
    use super::ProcessEntry;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    /// `CreateToolhelp32Snapshot` 的 PID 参数：0 = 全部进程。
    const SNAPSHOT_ALL_PROCESSES: u32 = 0;
    /// 进程表最多读多少条，异常情况下也不会无限循环。
    const MAX_SNAPSHOT_ENTRIES: usize = 65_536;
    /// 完整 exe 路径的缓冲（UTF-16 单元）。
    const IMAGE_PATH_CAPACITY: usize = 1024;
    /// Win32 `BOOL` 的假值；`OpenProcess` 的句柄不可继承。
    const WIN32_FALSE: i32 = 0;

    fn wide_to_string(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    pub(super) fn list_processes() -> Option<Vec<ProcessEntry>> {
        // SAFETY: 只读快照；句柄在函数末尾关闭。
        let snapshot =
            unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, SNAPSHOT_ALL_PROCESSES) };
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut out = Vec::new();
        // SAFETY: entry.dwSize 已按结构体大小填好。
        let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != WIN32_FALSE;
        while more && out.len() < MAX_SNAPSHOT_ENTRIES {
            out.push(ProcessEntry {
                pid: entry.th32ProcessID,
                parent_pid: entry.th32ParentProcessID,
                name: wide_to_string(&entry.szExeFile),
                path: None,
            });
            // SAFETY: 同上。
            more = unsafe { Process32NextW(snapshot, &mut entry) } != WIN32_FALSE;
        }
        // SAFETY: snapshot 是上面拿到的有效句柄，只关一次。
        unsafe { CloseHandle(snapshot) };
        Some(out)
    }

    pub(super) fn image_path(pid: u32) -> Option<String> {
        // SAFETY: 只申请受限查询权限；句柄在函数末尾关闭。
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, WIN32_FALSE, pid) };
        if process.is_null() {
            return None;
        }
        let mut buf = vec![0u16; IMAGE_PATH_CAPACITY];
        let mut len = buf.len() as u32;
        // SAFETY: buf 长度按元素数传入，API 回填实际长度。
        let queried = unsafe {
            QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len)
        };
        // SAFETY: process 是上面拿到的有效句柄，只关一次。
        unsafe { CloseHandle(process) };
        (queried != WIN32_FALSE).then(|| wide_to_string(&buf[..(len as usize).min(buf.len())]))
    }
}

#[cfg(test)]
#[path = "diagnosis_tests.rs"]
mod tests;
