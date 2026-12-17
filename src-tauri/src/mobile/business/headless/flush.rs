//! 推送循环（mobileBridge.ts `scheduleFlush` / `scheduleAppend` / `refreshOnline` 的宿主版）：
//! 图形版在 store 变化时投影，宿主没有 store 订阅，就按拍读库投影，靠读缓存（`caches.rs`）压住读库。
//!
//! - 有人改了状态（[`super::kick`] / `dirty`）立即投影；否则每 [`PROJECT_EVERY`] 一次；
//! - 有对话在跑时每 [`APPEND_EVERY`] 出一次增量（`append_tick`）；
//! - 投影说 phase / tail 被限流压住时稍后再投一次，限时卡到点时也投一次（`need.closed(expired)`）；
//! - 预发送队列在这里到点发出（没人在线也照发）。
use std::collections::HashSet;
use std::time::{Duration, Instant};

use super::super::super::service::SERVICE;
use super::super::view;
use super::{ack, inputs, live, send};

const PROJECT_EVERY: Duration = Duration::from_millis(500);
const APPEND_EVERY: Duration = Duration::from_millis(200);
/// 没人在线、也没有排着的消息时多久看一次。
const IDLE_WAIT: Duration = Duration::from_secs(1);
/// 被限流压住后多久再投（bridgePhase.ts 的最短间隔是 1 秒，这里多看几次也不会多推）。
const RESCHEDULE_DELAY: Duration = Duration::from_millis(250);

#[derive(Default)]
struct Clock {
    projected: Option<Instant>,
    reschedule: Option<Instant>,
    kicked: bool,
}

impl Clock {
    fn project_due(&self, now: Instant, dirty: bool, deadline_hit: bool) -> bool {
        let periodic = self
            .projected
            .is_none_or(|at| now.duration_since(at) >= PROJECT_EVERY);
        let rescheduled = self.reschedule.is_some_and(|at| at <= now);
        self.kicked || dirty || deadline_hit || periodic || rescheduled
    }
}

pub(super) async fn run() {
    let mut clock = Clock::default();
    loop {
        let wait = tick(&mut clock).await;
        clock.kicked = super::woken(wait).await;
    }
}

/// 到点的队首发出去：此刻在跑的对话以流注册表与还没收尾的轮次为准。
async fn send_due_queue() {
    let running = inputs::running().await;
    let due = {
        let mut busy: HashSet<String> = running.threads;
        {
            let mut live = live::lock();
            live.sweep(&running.streams);
            busy.extend(live.running_threads());
        }
        let mut core = super::core().await;
        let failed = |id: &str| live::lock().failed(id);
        core.queue.due(&busy, failed, Instant::now())
    };
    if !due.is_empty() {
        send::send_queued(due).await;
    }
}

/// 跑一拍，返回下一拍最多等多久。
async fn tick(clock: &mut Clock) -> Duration {
    send_due_queue().await;
    let mut core = super::core().await;
    if SERVICE.online_ids().is_empty() && core.online.is_empty() {
        clock.projected = None;
        return if core.queue.is_empty() {
            IDLE_WAIT
        } else {
            APPEND_EVERY
        };
    }
    let input = inputs::build(&mut core).await;
    let now = Instant::now();
    let deadline = view::next_deadline(&core.bridge, input.now);
    let deadline_hit = deadline.is_some_and(|at| at <= input.now as f64);
    let streaming = inputs::any_streaming(&input);
    let out = if clock.project_due(now, core.dirty, deadline_hit) {
        core.dirty = false;
        clock.projected = Some(now);
        let out = view::project(&mut core.bridge, &input);
        let again = view::take_reschedule(&mut core.bridge);
        clock.reschedule = again.then(|| now + RESCHEDULE_DELAY);
        out
    } else if streaming {
        view::append_tick(&mut core.bridge, &input)
    } else {
        Vec::new()
    };
    let mut out = core.paged.route(out);
    out.extend(core.paged.turns(&input));
    drop(core);
    ack::send(out);
    let mut wait = if streaming {
        APPEND_EVERY
    } else {
        PROJECT_EVERY
    };
    if let Some(at) = clock.reschedule {
        wait = wait.min(at.saturating_duration_since(now));
    }
    if let Some(at) = deadline {
        let left = (at - input.now as f64).max(0.0);
        wait = wait.min(Duration::from_millis(left as u64));
    }
    wait
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projection_runs_when_kicked_dirty_due_or_rescheduled() {
        let now = Instant::now();
        let fresh = Clock {
            projected: Some(now),
            ..Clock::default()
        };
        assert!(!fresh.project_due(now, false, false));
        assert!(fresh.project_due(now, true, false));
        assert!(fresh.project_due(now, false, true));
        assert!(Clock::default().project_due(now, false, false));
        let kicked = Clock {
            kicked: true,
            ..fresh
        };
        assert!(kicked.project_due(now, false, false));
        let later = Clock {
            projected: Some(now),
            reschedule: Some(now),
            kicked: false,
        };
        assert!(later.project_due(now + Duration::from_millis(1), false, false));
        assert!(Clock {
            projected: Some(now),
            ..Clock::default()
        }
        .project_due(now + PROJECT_EVERY, false, false));
    }
}
