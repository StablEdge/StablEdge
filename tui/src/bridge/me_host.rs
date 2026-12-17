//! StablEdge Me：连上的 Me 宿主不够当终端版的宿主时（[`crate::handshake::unsupported_me_host`]，
//! 即没合进终端桥改动的旧 Me 图形版），换成包里自带的纯终端宿主（用户 12-17 定：按能力选宿主）。
//!
//! 只换本客户端刚拉起的那个：图形版带 `--headless` 起时不接 `host.shutdown`，只能结束本客户端手里的
//! 子进程。别的情况（用户开着的图形版、以前拉起还在后台的）不动，照「不配套」停下，说明里让用户
//! 先退出它或者升级图形版。换过以后本进程不再用装好的图形版（[`crate::gui_install::skip_installed`]）。

use std::path::Path;
use std::process::Child;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::spawn::{self, HostKind};
use crate::i18n::t;

/// 最近一次判为不够用的宿主进程号（桥文件里的 `pid`，老宿主可能没有）。
static LAST_PID: Mutex<Option<u32>> = Mutex::new(None);
/// 结束旧宿主后最多等它退出这么久。
const EXIT_WAIT: Duration = Duration::from_secs(10);
const EXIT_POLL: Duration = Duration::from_millis(100);

/// 握手时判为不够用：记下对面的进程号，留给 [`replace`] 核对是不是本客户端拉起的。
pub(super) fn remember(pid: Option<u32>) {
    if let Ok(mut last) = LAST_PID.lock() {
        *last = pid;
    }
}

fn take() -> Option<u32> {
    LAST_PID.lock().ok().and_then(|mut last| last.take())
}

/// 能不能换（纯函数）：Me、还没换过、对面就是本客户端拉起的子进程、换上去的是纯终端宿主。
pub(crate) fn replaceable(
    me: bool,
    skipped: bool,
    child_pid: Option<u32>,
    host_pid: Option<u32>,
    next: Option<HostKind>,
) -> bool {
    let ours = matches!((child_pid, host_pid), (Some(a), Some(b)) if a == b);
    me && !skipped && ours && next == Some(HostKind::Headless)
}

/// 把本客户端刚拉起、不够用的旧图形版结束掉，改起包里自带的纯终端宿主；`child` 换成新的。
/// 换了返回 `Ok(true)`，调用方接着等桥；不能换返回 `Ok(false)`，调用方照「不配套」停下。
pub(super) fn replace(
    path: &Path,
    child: &mut Option<Child>,
    progress: &impl Fn(&str),
) -> Result<bool, String> {
    let host_pid = take();
    let skipped = crate::gui_install::installed_skipped();
    let child_pid = child.as_ref().map(Child::id);
    // 不看装好的图形版找一遍，看包里有没有自带的纯终端宿主。
    let next = spawn::bundled_host_exe();
    if !replaceable(
        cfg!(feature = "me"),
        skipped,
        child_pid,
        host_pid,
        next.as_ref().map(|exe| exe.kind),
    ) {
        return Ok(false);
    }
    let Some(exe) = next else {
        return Ok(false);
    };
    crate::gui_install::skip_installed();
    progress(&t("tui:cli.meHostReplaced"));
    if let Some(mut old) = child.take() {
        let _ = old.kill();
        wait_exit(&mut old);
    }
    // 旧宿主被结束时来不及删自己的桥文件：现在还在的就是它那份，删掉再起新的。
    let _ = std::fs::remove_file(path);
    *child = Some(spawn::spawn(&exe, progress)?);
    Ok(true)
}

fn wait_exit(child: &mut Child) {
    let deadline = Instant::now() + EXIT_WAIT;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(EXIT_POLL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_own_unsupported_child_is_replaced_by_the_bundled_host() {
        let headless = Some(HostKind::Headless);
        assert!(replaceable(true, false, Some(7), Some(7), headless));
        // 团队版、已经换过、不是本客户端拉起的、包里没有自带宿主：都不换。
        assert!(!replaceable(false, false, Some(7), Some(7), headless));
        assert!(!replaceable(true, true, Some(7), Some(7), headless));
        assert!(!replaceable(true, false, Some(7), Some(8), headless));
        assert!(!replaceable(true, false, None, Some(7), headless));
        assert!(!replaceable(true, false, Some(7), None, headless));
        assert!(!replaceable(
            true,
            false,
            Some(7),
            Some(7),
            Some(HostKind::Gui)
        ));
        assert!(!replaceable(true, false, Some(7), Some(7), None));
    }
}
