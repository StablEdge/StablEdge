//! 整组资源上限在状态报告里的那一段（`status.rs` 的 `GroupLimitsReport`，由 `linux_status.rs` 带出去）。
//!
//! 每次状态查询都重新探一遍，并把结论写回执行路径记住的那一份（`linux_cgroup_gate.rs`）：给不出的结论
//! 要过了期限才自己重探，用户修好系统以后去设置页看一眼，后面的调用马上恢复带整组上限。
//!
//! 报告说的是「现在的调用实际带不带」。两条执行路径都给整组内存上限（`linux.rs`、`linux_worker.rs`），所以探得出
//! 就是带：探测要 memory 控制器交给了用户、带内存上限的 scope 真起得来、每次调用自己的 slice 收得掉才算过。
//! CPU 那一项另看 cpu 控制器交没交给用户。

use std::future::Future;

use super::{probe_system, GroupGate, Verdict};
use crate::security::sandbox::status::GroupLimitsReport;

/// 重新探一次，结论写回 `groups`，再折成报告。
pub(in crate::security::sandbox) async fn refresh(groups: &GroupGate) -> GroupLimitsReport {
    refresh_with(probe_system, groups).await
}

pub(super) async fn refresh_with<Probing>(
    probe: impl FnOnce() -> Probing,
    groups: &GroupGate,
) -> GroupLimitsReport
where
    Probing: Future<Output = Verdict>,
{
    let verdict = probe().await;
    let report = report(&verdict);
    groups.settle(verdict);
    report
}

fn report(verdict: &Verdict) -> GroupLimitsReport {
    match verdict {
        Ok(support) => GroupLimitsReport {
            memory_enforced: true,
            cpu_enforced: support.cpu,
            reason: None,
        },
        Err(reason) => GroupLimitsReport {
            memory_enforced: false,
            cpu_enforced: false,
            reason: Some((*reason).to_owned()),
        },
    }
}

#[cfg(test)]
#[path = "linux_cgroup_report_tests.rs"]
mod tests;
