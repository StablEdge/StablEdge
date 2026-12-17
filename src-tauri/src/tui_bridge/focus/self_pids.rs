//! 自激排除：终端版自己显示在哪扇窗口里。
//!
//! 终端版跑在 conhost / Windows Terminal / IDE 内置终端里，agent 的回复会让它所在的窗口画面变化。
//! 盯了这扇窗口（或盯的显示器上开着它），回复本身就会触发下一轮。排除分两种（[`SelfExclusion`]）：
//! - **按窗口**：`console_hwnd`（客户端 `GetConsoleWindow` 的结果）与它所有者链的根窗口
//!   （`GetAncestor(GA_ROOTOWNER)`）。终端宿主用伪控制台时，控制台窗口是一扇看不见的伪窗口，
//!   宿主把它挂在自己的窗口下，根窗口才是用户看到的终端主窗；conhost 里根窗口就是它自己。
//!   这扇根窗口就是终端版所在的「顶层窗口」。
//! - **按进程**：`client_pid` 沿父进程链的祖先（Windows 用 Toolhelp32 进程快照），加上控制台窗口
//!   所属进程，**减去顶层窗口所属的进程**：一个进程可以开好几扇窗口（多窗口的终端、IDE），
//!   那个进程只排除终端版所在的这一扇，它的其他窗口照常可盯。
//! - 取不到控制台窗口或它的根窗口时退回原来的做法：顶层窗口的进程也按进程排除（宁可多排除）。
//!
//! 规则通用，不按任何终端产品特判。宿主没把伪窗口挂到自己窗口下时，根窗口就是伪窗口本身，
//! 终端宿主进程只能经父进程链按进程排除（与原来一样）。沿父链往上走到桌面外壳（`explorer.exe`）
//! 就停、且不收它：从资源管理器双击启动时，父链会走到它，排除它等于连资源管理器窗口都不让盯。
//!
//! Linux 上进程表从 `/proc` 读；父链会带上终端模拟器（shell 的祖先），它窗口上的 `_NET_WM_PID`
//! 就是这个进程。走到 pid 1 或用户会话的服务管理进程就停、且不收：它们名下是整个会话的程序。
//! `console_hwnd` 是终端窗口的 X 窗口号（客户端取 `$WINDOWID`，没给就只靠父链）；拿不到所有者链
//! 根窗口，走上面的退回路径（终端窗口所属进程按进程排除）。
//! 其它平台返回空集。
//! 没开 `focus-screen`（纯终端宿主）时不查窗口（不碰 user32 / X11），只按父进程链和控制台句柄本身排除。

use std::collections::{HashMap, HashSet};

#[cfg(feature = "focus-screen")]
use crate::focus::capture;
use crate::focus::capture::WindowInfo;

/// 父链最多往上走几层：防 PID 复用形成环、也防异常深的进程树。
const MAX_ANCESTOR_DEPTH: usize = 32;
/// 父链走到哪里就停、且不收（按平台各一份数据）：它们名下的窗口不是终端版的。
#[derive(Debug, Clone, Copy)]
pub(super) struct StopList {
    /// 按进程号停。
    pub pids: &'static [u32],
    /// 按可执行文件名停（不分大小写）。
    pub images: &'static [&'static str],
}

/// Windows：桌面外壳。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) const WINDOWS_STOPS: StopList = StopList {
    pids: &[],
    images: &["explorer.exe"],
};

/// Linux：pid 1（init），以及用户会话的服务管理进程（`systemd --user`，进程名同为 `systemd`）。
/// 拿不准的不列：多走一层只是多排除几个通常没有窗口的进程。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) const LINUX_STOPS: StopList = StopList {
    pids: &[1],
    images: &["systemd"],
};

#[cfg(not(target_os = "linux"))]
const PLATFORM_STOPS: StopList = WINDOWS_STOPS;
#[cfg(target_os = "linux")]
const PLATFORM_STOPS: StopList = LINUX_STOPS;

/// 客户端自报的身份（`focus.start` / `focus.pick` 的可选参数）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct ClientInfo {
    pub pid: Option<u32>,
    pub console_hwnd: Option<i64>,
}

/// 进程快照里的一项：父进程与可执行文件名。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ProcessEntry {
    pub parent: u32,
    pub image: String,
}

impl StopList {
    fn stops_at(&self, pid: u32, image: &str) -> bool {
        self.pids.contains(&pid)
            || self
                .images
                .iter()
                .any(|stop| image.eq_ignore_ascii_case(stop))
    }
}

/// 从 `start` 沿父链往上收集 PID（含 `start` 本身），用本平台的停止名单。纯函数。
pub(super) fn ancestor_chain(start: u32, table: &HashMap<u32, ProcessEntry>) -> Vec<u32> {
    ancestor_chain_until(start, table, &PLATFORM_STOPS)
}

/// 同 [`ancestor_chain`]，停止名单由调用方给（单测在任何平台上都能测两份名单）。
pub(super) fn ancestor_chain_until(
    start: u32,
    table: &HashMap<u32, ProcessEntry>,
    stops: &StopList,
) -> Vec<u32> {
    let mut chain = vec![start];
    let mut current = start;
    while chain.len() < MAX_ANCESTOR_DEPTH {
        let Some(entry) = table.get(&current) else {
            break;
        };
        let parent = entry.parent;
        if parent == 0 || chain.contains(&parent) {
            break;
        }
        match table.get(&parent) {
            Some(parent_entry) if !stops.stops_at(parent, &parent_entry.image) => {}
            // 父进程已退出（不在快照里）或在停止名单上：到此为止。
            _ => break,
        }
        chain.push(parent);
        current = parent;
    }
    chain
}

/// 终端版自己的窗口：句柄命中 `hwnds`，或所属进程命中 `pids`，都算。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct SelfExclusion {
    /// 按窗口排除：终端版所在的顶层窗口，以及控制台窗口本身。
    pub hwnds: HashSet<i64>,
    /// 按进程排除：这些进程的所有窗口。
    pub pids: HashSet<u32>,
}

impl SelfExclusion {
    pub fn is_empty(&self) -> bool {
        self.hwnds.is_empty() && self.pids.is_empty()
    }

    /// 这扇窗口是不是终端版自己的（不让盯）。
    pub fn excludes(&self, window: &WindowInfo) -> bool {
        self.hwnds.contains(&window.hwnd) || self.pids.contains(&window.pid)
    }
}

/// 控制台窗口与它所有者链的根窗口（终端版所在的顶层窗口），各自所属的进程；查不到的为 0。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct ConsoleWindow {
    pub hwnd: i64,
    pub pid: u32,
    pub root_hwnd: i64,
    pub root_pid: u32,
}

/// 由父进程链与控制台窗口算排除集合（规则见模块注释）。纯函数。
pub(super) fn exclusion_from(ancestors: &[u32], console: Option<ConsoleWindow>) -> SelfExclusion {
    let mut exclusion = SelfExclusion {
        hwnds: HashSet::new(),
        pids: ancestors.iter().copied().collect(),
    };
    if let Some(console) = console {
        exclusion.hwnds.extend([console.hwnd, console.root_hwnd]);
        exclusion.pids.insert(console.pid);
        if console.root_hwnd != 0 && console.root_pid != 0 {
            // 顶层窗口所在的进程只按窗口排除：它的其他窗口照常可盯。
            exclusion.pids.remove(&console.root_pid);
        } else {
            // 认不出顶层窗口：退回按进程排除，宁可多排除。
            exclusion.pids.insert(console.root_pid);
        }
    }
    exclusion.hwnds.remove(&0);
    exclusion.pids.remove(&0);
    exclusion
}

/// 查控制台窗口与它的根窗口（阻塞调用）。
#[cfg(feature = "focus-screen")]
fn console_window(hwnd: i64) -> ConsoleWindow {
    let root_hwnd = capture::root_owner_window(hwnd).unwrap_or(0);
    let root_pid = if root_hwnd == 0 {
        0
    } else {
        capture::window_process_id(root_hwnd)
    };
    ConsoleWindow {
        hwnd,
        pid: capture::window_process_id(hwnd),
        root_hwnd,
        root_pid,
    }
}

/// 纯终端宿主：查不了窗口所属进程与根窗口，只记句柄（其余按查不到填 0）。
#[cfg(not(feature = "focus-screen"))]
fn console_window(hwnd: i64) -> ConsoleWindow {
    ConsoleWindow {
        hwnd,
        ..ConsoleWindow::default()
    }
}

/// 收集终端版自己的窗口与进程（阻塞调用：进程快照与窗口查询都是同步系统调用）。
pub(super) fn collect_blocking(client: ClientInfo) -> SelfExclusion {
    if !cfg!(any(target_os = "windows", target_os = "linux")) {
        return SelfExclusion::default();
    }
    let ancestors = client
        .pid
        .filter(|pid| *pid != 0)
        .map(|pid| ancestor_chain(pid, &process_table()))
        .unwrap_or_default();
    let console = client
        .console_hwnd
        .filter(|hwnd| *hwnd != 0)
        .map(console_window);
    exclusion_from(&ancestors, console)
}

/// 在阻塞线程里跑 [`collect_blocking`]；线程异常时当作没有（只少排除，不出错）。
pub(super) async fn collect(client: ClientInfo) -> SelfExclusion {
    if client == ClientInfo::default() {
        return SelfExclusion::default();
    }
    tokio::task::spawn_blocking(move || collect_blocking(client))
        .await
        .unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn process_table() -> HashMap<u32, ProcessEntry> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    /// `CreateToolhelp32Snapshot` 的进程参数：列全部进程时填 0。
    const SNAPSHOT_ALL_PROCESSES: u32 = 0;
    let mut table = HashMap::new();
    // SAFETY: 标准 Toolhelp32 调用；句柄在函数末尾关闭。
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, SNAPSHOT_ALL_PROCESSES) };
    if snapshot == INVALID_HANDLE_VALUE {
        return table;
    }
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: entry 已按要求填好 dwSize。
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
    while more {
        let len = entry
            .szExeFile
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(entry.szExeFile.len());
        table.insert(
            entry.th32ProcessID,
            ProcessEntry {
                parent: entry.th32ParentProcessID,
                image: String::from_utf16_lossy(&entry.szExeFile[..len]),
            },
        );
        // SAFETY: 同上。
        more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
    }
    // SAFETY: snapshot 是上面拿到的有效句柄。
    unsafe { CloseHandle(snapshot) };
    table
}

/// Linux：`/proc` 下此刻能读到的进程（`hidepid` 挂载时别的用户的进程读不到，父链在那里就断）。
#[cfg(target_os = "linux")]
fn process_table() -> HashMap<u32, ProcessEntry> {
    crate::focus::capture::procfs::all()
        .into_iter()
        .map(|(pid, stat)| {
            (
                pid,
                ProcessEntry {
                    parent: stat.ppid,
                    image: stat.comm,
                },
            )
        })
        .collect()
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn process_table() -> HashMap<u32, ProcessEntry> {
    HashMap::new()
}

#[cfg(test)]
#[path = "self_pids_tests.rs"]
mod tests;
