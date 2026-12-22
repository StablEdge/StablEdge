//! 宿主运行时约定（方案 C 第 1b 步）：桥文件 / 宿主锁的位置、锁文件内容格式与相关常量。
//!
//! 图形版、终端宿主与终端客户端三方都要算出同一把锁：锁永远在桥文件同目录，各方都只用
//! [`host_lock_path`] 由桥文件推锁。宿主从自己实际写的桥文件推（不调 [`bridge_file_path`]），
//! 客户端从它找到的桥文件推；[`bridge_file_path`] 是客户端找桥文件的规则。锁本身
//! （Windows `LockFileEx`）在子模块。
//!
//! 锁文件正文是纯文本、一项一行：PID、宿主形态（[`HostKind`]）、数据版本；空文件或写到一半
//! 都按 [`LockBody::Unknown`] 处理，绝不据此判断「锁被谁拿着」——拿没拿住只看锁本身。
//!
//! 只读探测用 [`probe_shared`]：锁文件不存在时回 [`LockProbe::Missing`]、不建文件（客户端与
//! 图形版的说明框只看不建）；[`probe_host_lock`] 打开时会把文件建出来，只给宿主自己用。
//! 第 2 步只有 Windows 实现；Linux 线另加 `lock_unix.rs`（`flock`），提供同名的
//! `HostLock` / `probe_host_lock` / `probe_existing`。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(windows)]
mod lock_windows;
#[cfg(windows)]
pub use lock_windows::{probe_host_lock, HostLock};
// mac 分支（§63）：macOS 用 flock 实现同名接口；Linux 线仍留给后续的 lock_unix.rs。
#[cfg(target_os = "macos")]
mod lock_macos;
#[cfg(target_os = "macos")]
pub use lock_macos::{probe_host_lock, HostLock};

#[cfg(test)]
#[path = "host_runtime/tests.rs"]
mod tests;

/// 桥文件名（与终端客户端 `tui/src/protocol.rs` 的同名常量一致）。
pub const BRIDGE_FILE: &str = "tui-bridge.json";
/// 宿主锁文件名，与桥文件同目录。
pub const HOST_LOCK_FILE: &str = "host.lock";
/// 终端宿主的 PID 文件名，与桥文件同目录。
pub const HOST_PID_FILE: &str = "tui-host.pid";
/// 直接指定桥文件（内部版等改了数据根目录名的形态用）；规则同终端客户端 `bridge_file_path`。
pub const BRIDGE_FILE_ENV: &str = "STABLEDGE_TUI_BRIDGE";
/// e2e 数据目录覆盖（与宿主 `storage::data_root::E2E_DATA_DIR_ENV` 同名）。
pub const E2E_DATA_DIR_ENV: &str = "STABLEDGE_E2E_DATA_DIR";
/// 锁住的那一个字节的偏移：远在正文之后，读写正文不会撞上锁区。
pub const HOST_LOCK_BYTE_OFFSET: u64 = u32::MAX as u64;
/// 锁住的字节数。
pub const HOST_LOCK_BYTE_LEN: u64 = 1;
/// 拿锁失败后的重试次数与间隔（锁刚被前一个宿主放掉、句柄还没关完的窗口）。
pub const HOST_LOCK_RETRY_ATTEMPTS: u32 = 3;
pub const HOST_LOCK_RETRY_INTERVAL: Duration = Duration::from_millis(100);
/// 图形版在「对方也是图形版」或「刚重启 / 更新」时最多等多久（旧进程正在退出）。
pub const GUI_HOST_LOCK_MAX_WAIT: Duration = Duration::from_secs(10);
/// 拉起终端宿主时不脱离父进程作业对象（排查用）；值等于 [`NO_BREAKAWAY_VALUE`] 时生效。
pub const NO_BREAKAWAY_ENV: &str = "STABLEDGE_HOST_SPAWN_NO_BREAKAWAY";
pub const NO_BREAKAWAY_VALUE: &str = "1";
/// 终端宿主退出码：锁已被别的宿主拿着（sysexits `EX_TEMPFAIL`）。
pub const HOST_EXIT_LOCKED: i32 = 75;
/// 终端宿主退出码：数据版本比本程序新（sysexits `EX_PROTOCOL`）。
pub const HOST_EXIT_SCHEMA_NEWER: i32 = 76;
/// 终端宿主退出码：沙箱启动目录没登记齐（取不到以应用标识命名的目录；sysexits `EX_NOPERM`）。
/// 不带沙箱边界不能起 sidecar，宿主在拉起任何子进程之前就退出。
pub const HOST_EXIT_SANDBOX_UNREGISTERED: i32 = 77;

const KIND_GUI: &str = "gui";
const KIND_HOST: &str = "host";
const BODY_LINES: usize = 3; // PID、形态、数据版本

/// 客户端找桥文件的位置：`STABLEDGE_TUI_BRIDGE` > e2e 数据目录 > 系统数据根。与终端客户端规则逐条一致。
/// 宿主不调它：宿主的 e2e 覆盖是有条件的，也不往 `STABLEDGE_TUI_BRIDGE` 写，锁从它实际写的桥文件推。
pub fn bridge_file_path() -> PathBuf {
    resolve_bridge_file(
        std::env::var_os(BRIDGE_FILE_ENV),
        std::env::var_os(E2E_DATA_DIR_ENV),
        crate::layout::default_config_dir(),
    )
}

/// [`bridge_file_path`] 的纯函数部分：`data_root` 是没有任何覆盖时的数据根。
pub fn resolve_bridge_file(
    bridge_override: Option<OsString>,
    e2e_base: Option<OsString>,
    data_root: PathBuf,
) -> PathBuf {
    if let Some(path) = bridge_override {
        return PathBuf::from(path);
    }
    let root = match e2e_base {
        Some(base) => PathBuf::from(base).join(crate::layout::DATA_DIR_NAME),
        None => data_root,
    };
    root.join(BRIDGE_FILE)
}

/// 宿主锁文件：与桥文件同目录。
pub fn host_lock_path(bridge_file: &Path) -> PathBuf {
    bridge_file.with_file_name(HOST_LOCK_FILE)
}

/// 拿锁的宿主形态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKind {
    /// `agent-desktop` 这个二进制（带 `--headless`、终端版内嵌宿主也是这个）。
    Gui,
    /// 独立的终端宿主 `stabledge-host`（第 2 步）。
    Host,
}

impl HostKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Gui => KIND_GUI,
            Self::Host => KIND_HOST,
        }
    }

    fn parse(text: &str) -> Option<Self> {
        match text {
            KIND_GUI => Some(Self::Gui),
            KIND_HOST => Some(Self::Host),
            _ => None,
        }
    }
}

/// 锁文件正文。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostLockInfo {
    /// 拿锁的进程。
    pub pid: u32,
    pub kind: HostKind,
    /// 拿锁的宿主支持的 `user.db` 数据版本。
    pub schema: u32,
}

impl HostLockInfo {
    /// 写进锁文件的文本：一项一行，末尾带换行。
    pub fn render(&self) -> String {
        format!("{}\n{}\n{}\n", self.pid, self.kind.as_str(), self.schema)
    }
}

/// 只读探测宿主锁的结果（[`probe_shared`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockProbe {
    /// 没有锁文件：没有宿主（也从来没有过，或被删了）。
    Missing,
    /// 有锁文件，没人拿着（上一个宿主已经退了）。
    Free,
    /// 有宿主拿着。
    Held,
}

/// 只读地探一下锁：不存在就回 [`LockProbe::Missing`]，**不建文件**；存在时用共享锁试一下、
/// 拿到立刻放掉，不影响任何一方。其余失败（权限等）原样返回，由调用方决定怎么算。
#[cfg(any(windows, target_os = "macos"))]
pub fn probe_shared(path: &Path) -> std::io::Result<LockProbe> {
    if !path.is_file() {
        return Ok(LockProbe::Missing);
    }
    #[cfg(windows)]
    let probed = lock_windows::probe_existing(path);
    #[cfg(target_os = "macos")]
    let probed = lock_macos::probe_existing(path);
    match probed {
        Ok(true) => Ok(LockProbe::Held),
        Ok(false) => Ok(LockProbe::Free),
        // 判断之后、打开之前文件被删：同「不存在」。
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(LockProbe::Missing),
        Err(error) => Err(error),
    }
}

/// 读锁文件正文；读不到按 [`LockBody::Unknown`]。正文在锁区之前，锁着也读得到；不建文件。
pub fn read_host_lock_body(path: &Path) -> LockBody {
    std::fs::read_to_string(path).map_or(LockBody::Unknown, |text| LockBody::parse(&text))
}

/// 读到的锁文件正文。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockBody {
    Known(HostLockInfo),
    Unknown, // 空文件、写到一半或读不懂
}

impl LockBody {
    /// 解析正文；必须恰好三行且以换行结尾（写到一半的没有最后的换行）。
    pub fn parse(text: &str) -> Self {
        text.strip_suffix('\n')
            .and_then(parse_lines)
            .map_or(Self::Unknown, Self::Known)
    }
}

fn parse_lines(body: &str) -> Option<HostLockInfo> {
    let lines: Vec<&str> = body.split('\n').map(str::trim).collect();
    let [pid, kind, schema] = <[&str; BODY_LINES]>::try_from(lines).ok()?;
    Some(HostLockInfo {
        pid: pid.parse().ok()?,
        kind: HostKind::parse(kind)?,
        schema: schema.parse().ok()?,
    })
}
