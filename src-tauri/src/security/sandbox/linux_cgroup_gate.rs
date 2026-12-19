//! 记住「这台机器给不给得出整组资源上限」的探测结论（`linux_cgroup.rs`），整个进程共用一份。
//!
//! 给得出、给不出都记：给不出的每次调用都重探要多起好几个进程。重新探测的时机有四个：
//!
//! - 带着这一层起的进程退出码非 0（[`GroupGate::invalidate`]）。分不清是 `systemd-run` 自己没起来还是
//!   里面的程序自己退出非 0，所以只重新探测，结果照实交回，绝不去掉这一层重跑。
//! - 带着这一层起的进程结束以后读不出整组内存的计数，不管它是怎么结束的（也是 `invalidate`，在
//!   `linux_cgroup_run.rs` 里调）。结果照原样交回；不重新探测的话，状态里一直写着整组内存上限在强制，
//!   实际上超没超已经判不了。
//! - 状态查询重新探了一次，把结果写回来（[`GroupGate::settle`]）。
//! - 「给不出」的结论记了超过 [`REFUSAL_TTL`]：下一次调用前重探。探测那一刻试的那一次没等到（比如机器正卡）
//!   也会得出「给不出」；不设期限的话这一层会一直不套，直到用户去看状态页。「给得出」的结论不过期，
//!   只靠前两条作废。

use std::ffi::OsString;
use std::future::Future;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use super::slice::next_stem;
use super::{machine_cores, probe_system, reserved_name, GroupLimits, Scope, Verdict};

/// 「给不出」的结论记多久。过期后的重探由下一次调用顺带做，没有调用就不探，不起定时器。
const REFUSAL_TTL: Duration = Duration::from_secs(10 * 60);

struct Settled {
    verdict: Verdict,
    at: Instant,
}

pub(in crate::security::sandbox) struct GroupGate {
    settled: Mutex<Option<Settled>>,
    refusal_ttl: Duration,
}

impl GroupGate {
    pub(in crate::security::sandbox) const fn new() -> Self {
        Self::remembering_refusals_for(REFUSAL_TTL)
    }

    const fn remembering_refusals_for(refusal_ttl: Duration) -> Self {
        Self {
            settled: Mutex::new(None),
            refusal_ttl,
        }
    }

    /// 这次调用套哪一层 scope；`None` 是不套（没有要设的、变量重名、本机给不出）。
    pub(in crate::security::sandbox) async fn scope_for(
        &self,
        limits: GroupLimits,
        env: &[(OsString, OsString)],
    ) -> Option<Scope> {
        self.scope_with(probe_system, limits, env).await
    }

    /// `probe` 只在没有记住的结论（或者记住的「给不出」过期了）时才调。两个调用同时赶上会各探一次，
    /// 不加锁等。
    pub(super) async fn scope_with<Probing>(
        &self,
        probe: impl FnOnce() -> Probing,
        limits: GroupLimits,
        env: &[(OsString, OsString)],
    ) -> Option<Scope>
    where
        Probing: Future<Output = Verdict>,
    {
        if limits.memory_bytes.is_none() && limits.cpu_percent.is_none() {
            return None;
        }
        if let Some(variable) = reserved_name(env) {
            // 不能悄悄不套：只记变量名，不记值。
            tracing::warn!(
                variable,
                "调用方的环境变量和整组上限要用的重名，这一次调用不套整组上限"
            );
            return None;
        }
        let verdict = match self.known() {
            Some(verdict) => verdict,
            None => {
                let verdict = probe().await;
                if let Err(reason) = &verdict {
                    tracing::warn!(
                        reason = *reason,
                        "本机给不出整组资源上限，沙箱调用照常执行，只带按进程算的上限"
                    );
                }
                self.settle(verdict.clone());
                verdict
            }
        };
        Scope::plan(&verdict.ok()?, limits, machine_cores(), env, &next_stem())
    }

    /// 忘掉结论，下一次调用重新探测。
    pub(in crate::security::sandbox) fn invalidate(&self) {
        *self.slot() = None;
    }

    /// 记下一次探测的结论；「给不出」的期限从这一刻算起。
    pub(in crate::security::sandbox) fn settle(&self, verdict: Verdict) {
        *self.slot() = Some(Settled {
            verdict,
            at: Instant::now(),
        });
    }

    /// 测试用：现在有没有记住的结论。
    #[cfg(test)]
    pub(in crate::security::sandbox) fn is_settled(&self) -> bool {
        self.known().is_some()
    }

    /// 还作数的结论。过期的「给不出」当作没有，留着不清：重探完会被新结论盖掉。
    fn known(&self) -> Option<Verdict> {
        match &*self.slot() {
            Some(settled) if settled.verdict.is_ok() || settled.at.elapsed() < self.refusal_ttl => {
                Some(settled.verdict.clone())
            }
            _ => None,
        }
    }

    /// 锁里只有一次赋值或一次克隆，拿着锁的线程 panic 不会留下半截数据，所以中毒了照常用。
    fn slot(&self) -> MutexGuard<'_, Option<Settled>> {
        self.settled.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
#[path = "linux_cgroup_gate_tests.rs"]
mod tests;
