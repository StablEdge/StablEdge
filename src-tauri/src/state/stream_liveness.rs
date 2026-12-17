//! 流槽判活：`agent_send_message` 撞上同对话已有流槽时，判断旧流是真活着还是僵尸槽（Q-286-3）。
//!
//! 流槽要等整轮收尾（门禁 + 落库）后才注销；收尾卡住、sidecar 发完终结帧不断开连接、
//! sidecar 已换实例时，旧槽会一直挂着，新消息被 `AGENT_THREAD_STREAM_ACTIVE` 永久拒收。
//! 读循环每收到一块字节记一次 [`StreamLiveness::note_frame`]，转发终结帧时记一次
//! [`StreamLiveness::note_terminal`]；时间按槽自己的单调时钟计，不受系统时钟回拨影响。
//!
//! [`classify_busy`] 是纯函数，只看快照与当前 sidecar 身份，分三档：
//! - [`BusyVerdict::Dead`]：旧任务已经不在了，直接回收；
//! - [`BusyVerdict::Stale`]：疑似僵死，先中止、等清理，再回收；
//! - [`BusyVerdict::Alive`]：确实在跑，照旧拒绝。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use super::StreamAbortSlot;

/// 「从未转发过终结帧」在原子里的取值；登记时刻记为 1，保证真实标记不会撞上它。
const NO_TERMINAL: u64 = 0;
/// 标记的最小取值，见 [`NO_TERMINAL`]。
const MIN_MARK_MS: u64 = 1;

/// 一条流的存活标记，挂在 [`StreamAbortSlot::liveness`] 上，读循环与判活方共享。
#[derive(Debug)]
pub struct StreamLiveness {
    born: Instant,
    last_frame_ms: AtomicU64,
    terminal_ms: AtomicU64,
}

impl Default for StreamLiveness {
    fn default() -> Self {
        Self {
            born: Instant::now(),
            last_frame_ms: AtomicU64::new(MIN_MARK_MS),
            terminal_ms: AtomicU64::new(NO_TERMINAL),
        }
    }
}

impl StreamLiveness {
    fn elapsed_ms(&self) -> u64 {
        let elapsed = u64::try_from(self.born.elapsed().as_millis()).unwrap_or(u64::MAX);
        elapsed.max(MIN_MARK_MS)
    }

    /// 读循环收到任意字节（含 sidecar 心跳 ping）。
    pub fn note_frame(&self) {
        self.last_frame_ms
            .store(self.elapsed_ms(), Ordering::Relaxed);
    }

    /// 终结帧（done / error）已转发给前端。
    pub fn note_terminal(&self) {
        let now = self.elapsed_ms();
        self.last_frame_ms.store(now, Ordering::Relaxed);
        self.terminal_ms.store(now, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> LivenessSnapshot {
        let terminal_ms = self.terminal_ms.load(Ordering::Relaxed);
        LivenessSnapshot {
            elapsed_ms: self.elapsed_ms(),
            last_frame_ms: self.last_frame_ms.load(Ordering::Relaxed),
            terminal_ms: (terminal_ms != NO_TERMINAL).then_some(terminal_ms),
        }
    }
}

#[cfg(test)]
impl StreamLiveness {
    /// 测试用：槽在 `age_ms` 之前登记，此后再没收到帧；`terminal` 为真时终结帧在登记时就已转发。
    pub fn aged_for_tests(age_ms: u64, terminal: bool) -> Self {
        let age = std::time::Duration::from_millis(age_ms);
        Self {
            born: Instant::now()
                .checked_sub(age)
                .expect("测试机开机时长应大于槽龄"),
            last_frame_ms: AtomicU64::new(MIN_MARK_MS),
            terminal_ms: AtomicU64::new(if terminal { MIN_MARK_MS } else { NO_TERMINAL }),
        }
    }
}

/// 判活时刻的标记快照（毫秒，均相对槽登记时刻）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LivenessSnapshot {
    pub elapsed_ms: u64,
    pub last_frame_ms: u64,
    pub terminal_ms: Option<u64>,
}

/// 判活阈值；取值见 `commands::agent::constants::stream_reclaim`。
#[derive(Clone, Copy, Debug)]
pub struct ReclaimPolicy {
    pub terminal_grace_ms: u64,
    pub silence_limit_ms: u64,
}

/// 新请求此刻拿到的 sidecar 实例身份。
#[derive(Clone, Copy, Debug)]
pub struct SidecarIdentity {
    /// 代际号：每次 spawn 换新，进程内单调，单凭它就能区分 sidecar 实例。
    pub generation: u64,
}

/// 判定原因，写进回收日志。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReclaimReason {
    /// 旧任务已结束，abort 接收端都没了。
    TaskGone,
    /// 旧任务收尾已完成，只差注销。
    FinishedNotReleased,
    /// sidecar 已换实例，旧流不可能还在跑。
    SidecarReplaced,
    /// 终结帧转发后超过宽限仍未注销。
    TerminalGraceExpired,
    /// 超过静默上限没收到任何帧（含心跳）。
    SilenceLimitExceeded,
}

impl ReclaimReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TaskGone => "task_gone",
            Self::FinishedNotReleased => "finished_not_released",
            Self::SidecarReplaced => "sidecar_replaced",
            Self::TerminalGraceExpired => "terminal_grace_expired",
            Self::SilenceLimitExceeded => "silence_limit_exceeded",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BusyVerdict {
    Dead(ReclaimReason),
    Stale(ReclaimReason),
    Alive,
}

/// 旧槽分档。先看「一定已死」的确定信号，再看时间判据；都不满足就是活着。
pub fn classify_busy(
    slot: &StreamAbortSlot,
    current: SidecarIdentity,
    policy: ReclaimPolicy,
) -> BusyVerdict {
    if slot.tx.is_closed() {
        return BusyVerdict::Dead(ReclaimReason::TaskGone);
    }
    if *slot.completion_rx.borrow() {
        return BusyVerdict::Dead(ReclaimReason::FinishedNotReleased);
    }
    if slot.generation != current.generation {
        return BusyVerdict::Dead(ReclaimReason::SidecarReplaced);
    }
    classify_snapshot(slot.liveness.snapshot(), policy)
}

/// 只按时间判据分档（[`classify_busy`] 的后半段，单测直接喂快照）。
pub fn classify_snapshot(snapshot: LivenessSnapshot, policy: ReclaimPolicy) -> BusyVerdict {
    let since = |mark: u64| snapshot.elapsed_ms.saturating_sub(mark);
    if let Some(terminal_ms) = snapshot.terminal_ms {
        if since(terminal_ms) >= policy.terminal_grace_ms {
            return BusyVerdict::Stale(ReclaimReason::TerminalGraceExpired);
        }
    }
    if since(snapshot.last_frame_ms) >= policy.silence_limit_ms {
        return BusyVerdict::Stale(ReclaimReason::SilenceLimitExceeded);
    }
    BusyVerdict::Alive
}

#[cfg(test)]
#[path = "stream_liveness_tests.rs"]
mod tests;
