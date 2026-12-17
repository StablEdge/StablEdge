//! 启动时拿宿主锁：图形版（方案 C 第 1b 步）与纯终端宿主 `stabledge-host`（第 2 步）。
//!
//! 不变量：**锁和桥文件在同一个目录**。宿主端的锁放在宿主实际写桥文件的那个目录：
//! `host_lock_path(&bridge_file::path())`（[`lock_path`]）。不经 storage-locator 的
//! `bridge_file_path()` 推：它无条件认 e2e 覆盖与 `STABLEDGE_TUI_BRIDGE`，而宿主写桥文件用的
//! `data_root::config_dir()` 只在 debug + dev 渠道（或带 e2e 标记）时才认 e2e 覆盖、从不写
//! `STABLEDGE_TUI_BRIDGE`；照它推，正式包里有人设了这两个变量锁就会和桥文件分开。客户端由它找到的
//! 桥文件推锁路径，两端只用 [`host_lock_path`] 这一个函数。第 2 步的 `stabledge-host` 写桥文件也必须
//! 调同一个 `bridge_file::path()`，锁才始终跟着桥文件。
//!
//! 形态：`agent-desktop` 这个二进制一律记 [`HostKind::Gui`]（带 `--headless`、终端版内嵌宿主也是）：
//! 它对 `host.shutdown` 回 `TUI_BRIDGE_UNSUPPORTED`，不能让说明框照「终端宿主」的停法提示。
//! [`HostKind::Host`] 只给 `stabledge-host` 用（[`acquire_for_host`]）。
//!
//! 拿不到时怎么办（第 2 步起）：被别的宿主拿着（[`AcquireOutcome::Held`]）时两种宿主都以
//! `HOST_EXIT_LOCKED`（75）退出，图形版先按拿锁方的形态弹说明框（`host::gui::lock_gate`）；锁文件
//! 打不开、系统不支持等（[`AcquireOutcome::Unavailable`]）时照常启动，只记 warn。
//!
//! 等多久：图形版在锁文件记着上一位是图形版、或者上次会话是应用主动重启 / 更新重启时，旧进程
//! 多半正在退出，最多等 [`GUI_HOST_LOCK_MAX_WAIT`]；否则只按 [`HOST_LOCK_RETRY_ATTEMPTS`] 重试几次。
//! 这段等待是同步的（在 setup 里挡住启动）：旧进程退出前还按着 user.db、网关端口和 sidecar，
//! 先往下走就会和它抢库与端口。`stabledge-host` 一律最多等 [`GUI_HOST_LOCK_MAX_WAIT`]：终端只在桥连不上
//! 时才拉起它，这时拿着锁的宿主多半正在退出；它若其实健康，终端连上它的桥，新拉起的这个等满后以 75 退出。
//!
//! 句柄不可继承（见 storage-locator 的实现），拉起的 sidecar 等子进程不会替本进程拿着锁；
//! 句柄放在进程级 [`HELD`] 里直到进程退出，由系统放锁。

use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use stabledge_storage_locator::{
    host_lock_path, read_host_lock_body, HostKind, HostLock, HostLockInfo, LockBody,
    GUI_HOST_LOCK_MAX_WAIT, HOST_LOCK_RETRY_ATTEMPTS, HOST_LOCK_RETRY_INTERVAL,
    USER_SCHEMA_VERSION,
};
// 「终端宿主拿着吗」只有图形版用：只有它要在开会话前给终端宿主让位。
#[cfg(feature = "gui")]
use stabledge_storage_locator::{probe_shared, LockProbe};

use super::constants::HOST_LOG_TARGET;
#[cfg(feature = "gui")]
use crate::crash::ExitReason;

static HELD: OnceLock<HostLock> = OnceLock::new();

/// 拿锁的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcquireOutcome {
    /// 拿到了（或本进程早就拿着）。
    Acquired,
    /// 别的宿主拿着；`holder` 是重试完以后读到的锁文件正文（当前持有者）。
    Held { holder: LockBody },
    /// 锁文件打不开、系统不支持等：照常启动（已记 warn）。
    Unavailable,
}

/// 图形版：由 [`super::gui::attach_at_startup`] 在装好宿主上下文之后调一次（须在会话标记之后：
/// 要读上次会话的结束原因）。本进程已拿着时直接回 [`AcquireOutcome::Acquired`]。
#[cfg(feature = "gui")]
pub fn acquire_at_startup() -> AcquireOutcome {
    if HELD.get().is_some() {
        return AcquireOutcome::Acquired;
    }
    let attempts = attempts_for(&read_host_lock_body(&lock_path()), restarted());
    acquire(startup_kind(), attempts)
}

/// 纯终端宿主 `stabledge-host`：记 [`HostKind::Host`]，固定最多等 [`GUI_HOST_LOCK_MAX_WAIT`]（理由见模块注释）。
pub fn acquire_for_host() -> AcquireOutcome {
    if HELD.get().is_some() {
        return AcquireOutcome::Acquired;
    }
    acquire(HostKind::Host, host_attempts())
}

/// `stabledge-host` 试几次。
pub(crate) fn host_attempts() -> u32 {
    attempts_within(GUI_HOST_LOCK_MAX_WAIT, HOST_LOCK_RETRY_INTERVAL)
}

fn acquire(kind: HostKind, attempts: u32) -> AcquireOutcome {
    let path = lock_path();
    match HostLock::acquire(&path, attempts, HOST_LOCK_RETRY_INTERVAL) {
        Ok(Some(mut lock)) => {
            let info = HostLockInfo {
                pid: std::process::id(),
                kind,
                schema: USER_SCHEMA_VERSION,
            };
            if let Err(error) = lock.write_info(&info) {
                tracing::warn!(target: HOST_LOG_TARGET, %error, "host lock body write failed");
            }
            let _ = HELD.set(lock);
            tracing::info!(target: HOST_LOG_TARGET, ?kind, "host lock acquired");
            AcquireOutcome::Acquired
        }
        Ok(None) => {
            let holder = read_host_lock_body(&path);
            tracing::warn!(
                target: HOST_LOG_TARGET,
                attempts,
                ?holder,
                "host lock is held by another host"
            );
            AcquireOutcome::Held { holder }
        }
        Err(error) => {
            tracing::warn!(target: HOST_LOG_TARGET, %error, "host lock unavailable; starting without it");
            AcquireOutcome::Unavailable
        }
    }
}

/// 纯终端宿主正拿着锁吗：只读探测（不建文件、不动锁），再看正文记的形态。图形版在开会话之前调：
/// `stabledge-host` 不会自己退，不必等；也不能先开会话，否则会改写它正在用的会话标记。
/// 只在探到有人拿着时读正文，正文读不懂时不算（交给后面的 [`acquire_at_startup`] 处理）。
#[cfg(feature = "gui")]
pub fn terminal_host_holding() -> bool {
    let path = lock_path();
    matches!(probe_shared(&path), Ok(LockProbe::Held))
        && matches!(
            read_host_lock_body(&path),
            LockBody::Known(HostLockInfo {
                kind: HostKind::Host,
                ..
            })
        )
}

/// 本二进制拿锁时记的形态：一律 [`HostKind::Gui`]，不看是不是无窗口启动（理由见模块注释）。
#[cfg(feature = "gui")]
pub(crate) fn startup_kind() -> HostKind {
    HostKind::Gui
}

/// 宿主锁位置：宿主实际写桥文件的那个目录下的 `host.lock`。
pub(crate) fn lock_path() -> PathBuf {
    host_lock_path(&crate::tui_bridge::bridge_file::path())
}

/// 上次会话是不是应用主动重启或更新重启（旧进程可能还没退干净）。
#[cfg(feature = "gui")]
fn restarted() -> bool {
    crate::crash::last_exit_status()
        .previous
        .is_some_and(|record| is_restart(record.reason))
}

#[cfg(feature = "gui")]
pub(crate) fn is_restart(reason: ExitReason) -> bool {
    matches!(reason, ExitReason::Relaunch | ExitReason::UpdateRestart)
}

/// 这次最多试几次：上一位是图形版或刚重启时等满 [`GUI_HOST_LOCK_MAX_WAIT`]，否则按常规重试。
#[cfg(feature = "gui")]
pub(crate) fn attempts_for(previous: &LockBody, restarted: bool) -> u32 {
    let previous_gui = matches!(
        previous,
        LockBody::Known(HostLockInfo {
            kind: HostKind::Gui,
            ..
        })
    );
    if restarted || previous_gui {
        attempts_within(GUI_HOST_LOCK_MAX_WAIT, HOST_LOCK_RETRY_INTERVAL)
    } else {
        HOST_LOCK_RETRY_ATTEMPTS
    }
}

/// `wait` 内按 `interval` 能试几次（至少常规次数）。
pub(crate) fn attempts_within(wait: Duration, interval: Duration) -> u32 {
    let per_interval = wait.as_millis() / interval.as_millis().max(1);
    u32::try_from(per_interval)
        .unwrap_or(u32::MAX)
        .max(HOST_LOCK_RETRY_ATTEMPTS)
}

#[cfg(test)]
#[path = "lock_tests.rs"]
mod tests;
