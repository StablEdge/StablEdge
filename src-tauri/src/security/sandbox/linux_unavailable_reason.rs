//! Linux 上沙箱被判不可用时，可以交给模型和用户的原因码，以及记住「最近一次是为什么」的那个槽。
//!
//! 为什么要记：执行路径对外只有一个不带数据的 `SandboxError::Unavailable`（各平台共用），原因码原先
//! 只进日志。本地 Skill 脚本的路由（`security/server/routes/skill_script_local_reason.rs`）在返回
//! 「沙箱不可用」时来这里取原因码，放进错误体的 `reason`；Sidecar 按它多说一句怎么修
//! （`python/app/tools/skill_script_platform_hints.py`）。
//!
//! 规矩：
//!
//! - 只记 [`REPORTABLE_REASONS`] 这张单子上的码，槽里存的是单子里的序号：给出去的只可能是这里写死的
//!   字符串，启动器吐出来的原文到不了外面。单子外的码（启动器以后新增的、写法不合规的）不记，调用方
//!   照旧只说笼统的那句。
//! - 探测过了就清；路由每开始处理一次本地调用也先清。所以读到的只会是这次调用期间记下的，不会把更早
//!   的原因安到后来别的失败上（「沙箱不可用」这个码还包着别的失败，比如启动器自己报错）。
//! - 整个进程一个槽（挂在共用的探测结论上），不按调用分。几个调用同时进来时，读到的可能是空（被别的
//!   调用清了），也可能是同一时刻另一次探测记下的；前一种落回笼统那句，后一种说的也是这台机器此刻的
//!   状况。为这个加锁或者按调用传不值得。
//! - 只有一次性调用（Skill 脚本）在启动器不在时来记；长驻 Worker 被拒时调用方看到什么是另一件事，
//!   不在这里。两条路共用探测结论，所以 Worker 那边探测不过也会记进来，读的只有本地 Skill 的路由。
//! - 单子增减时，Python 那张表要一起改（`linux_unavailable_reason_tests.rs` 里有一条对着那个文件查）。

use std::sync::atomic::{AtomicUsize, Ordering};

use super::linux::PROBE_GATE;
use super::linux_probe::{
    REASON_EXIT_MISMATCH, REASON_PROTO_TOO_OLD, REASON_REPORT_MISSING, REASON_SPAWN_FAILED,
    REASON_TIMEOUT, REASON_WAIT_FAILED,
};
use super::linux_status::REASON_LAUNCHER_MISSING;

/// 可以对外说的原因码。前七个是启动器 `probe` 报的（`src-tauri/sandbox-launcher/src/probe.rs` 的
/// `REASON_*`），后面是宿主这一侧的。含义见 `docs/error-codes.md` 的 55.2、55.3。
pub(super) const REPORTABLE_REASONS: [&str; 14] = [
    "SBX_LANDLOCK_UNAVAILABLE",
    "SBX_BWRAP_NOT_FOUND",
    "SBX_BWRAP_UNTRUSTED",
    "SBX_BWRAP_VERSION_UNKNOWN",
    "SBX_USERNS_DISABLED",
    "SBX_USERNS_APPARMOR",
    "SBX_SELFTEST_FAILED",
    REASON_LAUNCHER_MISSING,
    REASON_PROTO_TOO_OLD,
    REASON_SPAWN_FAILED,
    REASON_WAIT_FAILED,
    REASON_TIMEOUT,
    REASON_REPORT_MISSING,
    REASON_EXIT_MISMATCH,
];
/// 槽里没有东西时的值。有东西时存的是单子里的序号，所以拿单子的长度当「空」。
const EMPTY: usize = REPORTABLE_REASONS.len();

/// 最近一次判「不可用」的原因。
pub(super) struct RefusalSlot(AtomicUsize);

impl RefusalSlot {
    pub(super) const fn new() -> Self {
        Self(AtomicUsize::new(EMPTY))
    }

    /// 记下原因。单子外的码不记，并且把原来的清掉：这一次的原因说不出来，不能留着上一次的。
    pub(super) fn record(&self, code: &str) {
        let index = REPORTABLE_REASONS
            .iter()
            .position(|known| *known == code)
            .unwrap_or(EMPTY);
        self.0.store(index, Ordering::Release);
    }

    pub(super) fn clear(&self) {
        self.0.store(EMPTY, Ordering::Release);
    }

    pub(super) fn get(&self) -> Option<&'static str> {
        REPORTABLE_REASONS
            .get(self.0.load(Ordering::Acquire))
            .copied()
    }
}

/// 路由开始处理一次本地 Skill 脚本调用时调：忘掉之前记下的原因。
pub(crate) fn forget() {
    PROBE_GATE.refusal().clear();
}

/// 路由要返回「沙箱不可用」时调：这次调用期间记下的原因码，没有就是 `None`。
pub(crate) fn current() -> Option<&'static str> {
    PROBE_GATE.refusal().get()
}

/// 测试用：照「启动器不在」的样子往进程共用的槽里记一笔。
#[cfg(test)]
pub(crate) fn record_launcher_missing_for_test() {
    let _ = PROBE_GATE.launcher_missing();
}

#[cfg(test)]
#[path = "linux_unavailable_reason_tests.rs"]
mod tests;
