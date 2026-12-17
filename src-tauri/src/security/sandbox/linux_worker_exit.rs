//! 长驻 Worker 自己退出时，沙箱这一层做的事：按退出码让记住的两份探测结论作废。
//!
//! # 退出码 125：沙箱探测结论作废
//!
//! 启动器自身失败（沙箱没建起来、参数对不上）时以 125 退出。一次性调用认出这种失败后让探测结论作废
//! （`linux.rs`），下次调用重新探测。长驻 Worker 这条路以前不看退出码：应用运行期间沙箱变得不可用
//! （比如启动器的 AppArmor 放行被停用）时，Worker 每次重拉都一启动就退出，调用方数够次数就把它隔离，
//! 探测结论却一直是「可用」。这里补上同一个动作：退出码是 125 就让探测结论作废。下一次启动先重新探测，
//! 探不过直接报 `SANDBOX_UNAVAILABLE`，不起进程。
//!
//! 只凭退出码，因为这一层手里没有 Worker 的 stderr。Worker 自己也能以 125 退出，后果只是多探测一次：
//! 探测结论对不对不受影响，也不会因此换一种方式启动。
//!
//! 管不到的：探测过了、启动器却仍然以 125 退出（宿主带的参数它不认，或目录在它那一层被拒）。
//! 重新探测对这一类没用，调用方照旧数次数。
//!
//! # 任何非 0 退出码：整组上限的结论作废
//!
//! Worker 前面可能套着一层 `systemd-run`（`linux_cgroup.rs`）。它自己没起来时退出码是 1，和 Worker 自己
//! 退出 1 分不开，所以和一次性调用同一条规矩：退出码非 0 就让整组上限的结论作废，下一次启动前重新探测。
//! 不这样做的话，应用运行期间用户管理器够不着了，Worker 每次重拉都死在这一层上，而这一层本来是给不出
//! 就不套的。这里不知道退出的那个 Worker 套没套，没套的也照样重探一次，只多几个探测用的进程。
//!
//! 被宿主结束的 Worker 是被信号结束的，没有退出码，两份结论都不动。

use super::super::linux::{GroupGate, GROUP_GATE, LAUNCHER_FAILED_EXIT, PROBE_GATE};
use super::super::linux_probe::ProbeGate;

const EXIT_SUCCESS: i32 = 0;

/// 调用方头一次看到 Worker 已经退出时调一次。`exit_code` 是它的退出码，被信号结束的没有。
pub(crate) fn worker_exited(exit_code: Option<i32>) {
    note_exit(&PROBE_GATE, &GROUP_GATE, exit_code);
}

/// 两份探测结论由参数给，测试里换成自己的。
pub(super) fn note_exit(gate: &ProbeGate, groups: &GroupGate, exit_code: Option<i32>) {
    let Some(code) = exit_code else {
        return;
    };
    if code != EXIT_SUCCESS {
        groups.invalidate();
    }
    if code == LAUNCHER_FAILED_EXIT {
        tracing::warn!("长驻 Worker 以启动器自身失败的退出码退出，下次启动前重新探测沙箱");
        gate.invalidate();
    }
}

#[cfg(test)]
#[path = "linux_worker_exit_tests.rs"]
mod tests;
