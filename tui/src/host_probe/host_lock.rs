//! 宿主锁（方案 C，对齐稿 v2 第 4 节、9.3）：客户端只读地看一眼锁在不在、有没有人拿着、谁拿着。
//!
//! - 锁永远和桥文件在同一个目录：从本客户端找到的桥文件（[`crate::bridge::bridge_file_path`]，
//!   含 `STABLEDGE_TUI_BRIDGE` 覆盖）用共享的 `host_lock_path` 推，不另算。
//! - 锁文件不存在（[`LockState::Missing`]）按「没有宿主」处理，不报锁错误。探测用共享的
//!   `probe_shared`：只读打开、不建文件，不替宿主在别处建锁。
//! - 拿没拿住只看锁本身；拿锁的是哪种宿主看正文（[`LockBody`]），正文读不懂不影响前者。

use std::io;
use std::path::{Path, PathBuf};

use stabledge_storage_locator::{
    host_lock_path, read_host_lock_body, HostKind, LockBody, LockProbe,
};

use crate::i18n::t;

/// 锁被拿着、桥一直连不上时的说明：拿锁的是纯终端宿主（或正文读不懂）/ 图形版
/// （`agent-desktop`，含 `--headless` 和内嵌终端，宿主一律记 `gui`）。
const LOCKED_KEY: &str = "tui:host.lockedUnreachable";
const LOCKED_GUI_KEY: &str = "tui:host.lockedUnreachableGui";

/// 宿主锁的状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LockState {
    /// 没有锁文件：没有宿主。
    Missing,
    /// 有锁文件，没人拿着（上一个宿主已经退了）；探测出错（权限等）也算这个，单实例互斥量照样兜底。
    Free,
    /// 有宿主拿着；带上锁文件正文。
    Held(LockBody),
}

impl LockState {
    /// 算不算「有宿主在跑」：只有确实被拿着才算。
    pub fn held(self) -> bool {
        matches!(self, Self::Held(_))
    }
}

/// 本客户端该看的那把锁：桥文件同目录。
pub fn lock_path() -> PathBuf {
    host_lock_path(&crate::bridge::bridge_file_path())
}

/// 锁文件的状态；不存在时不建文件。
pub fn lock_state(lock: &Path) -> LockState {
    from_probe(probe(lock), lock)
}

/// 探测结果 → 状态：拿着才去读正文（共享的 `read_host_lock_body`，读不到、读不懂都是 Unknown）。
fn from_probe(probe: io::Result<LockProbe>, lock: &Path) -> LockState {
    match probe {
        Ok(LockProbe::Missing) => LockState::Missing,
        Ok(LockProbe::Held) => LockState::Held(read_host_lock_body(lock)),
        Ok(LockProbe::Free) | Err(_) => LockState::Free,
    }
}

// mac 分支 §63：macOS 的宿主锁是 flock，同样用共享的 probe_shared。
#[cfg(any(windows, target_os = "macos"))]
fn probe(lock: &Path) -> io::Result<LockProbe> {
    stabledge_storage_locator::probe_shared(lock)
}

/// 其他平台的锁由各平台分支以新文件补；这里只看在不在，不探有没有人拿着（行为和以前一样）。
#[cfg(not(any(windows, target_os = "macos")))]
fn probe(lock: &Path) -> io::Result<LockProbe> {
    Ok(if lock.is_file() {
        LockProbe::Free
    } else {
        LockProbe::Missing
    })
}

/// 锁被拿着时给用户看的说明（按正文里的宿主种类选）；没被拿着时为 `None`。
pub fn held_text(lock: &Path) -> Option<String> {
    match lock_state(lock) {
        LockState::Held(body) => Some(locked_text(body)),
        LockState::Missing | LockState::Free => None,
    }
}

/// 「锁被拿着、桥连不上」的说明：图形版说「图形版」，其余（含正文读不懂）用通用说法。
pub fn locked_text(body: LockBody) -> String {
    match body {
        LockBody::Known(info) if info.kind == HostKind::Gui => t(LOCKED_GUI_KEY),
        _ => t(LOCKED_KEY),
    }
}

#[cfg(test)]
#[path = "host_lock_tests.rs"]
mod tests;
