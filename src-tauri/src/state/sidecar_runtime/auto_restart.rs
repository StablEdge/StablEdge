//! sidecar 崩溃后自动重启（对齐稿 §10 第 4 条，用户 12-10 定 a）。
//!
//! - 只处理**已经 `Ready` 的那一代**自己退出（崩溃、被外部结束）或心跳判定卡死被杀；启动、握手途中退出仍归启动重试，
//!   宿主主动停止（重启、切账号、退出）不算崩溃，见 `sidecar::exit_watch`。
//! - 预算：[`WINDOW`] 内最多 [`MAX_IN_WINDOW`] 次；用完写 `Failed { SIDECAR_EXITED_UNEXPECTEDLY }`，
//!   等用户在失败页手动重试。
//! - 先发 `Restarting { attempt }`，等 [`backoff`] 后再起；等待期间用户手动重启或切了账号
//!   （生命周期已不是这次的 `Restarting`），就不再插手。
//! - 在途的对话流随管道断开按 `PIPE_PEER_GONE` 结束，不自动重放。

use std::collections::VecDeque;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::sidecar::codes;
use crate::sidecar::CrashHook;
use crate::state::lifecycle::{emit_sidecar_failed, emit_sidecar_restarting};
use crate::state::sidecar_lifecycle::SidecarLifecycle;
use crate::state::AppState;

/// 预算窗口。
const WINDOW: Duration = Duration::from_secs(10 * 60);
/// 窗口内最多自动重启几次。
const MAX_IN_WINDOW: usize = 3;
/// 第 n 次重启前等 n 倍这么久，给崩溃现场（端口、文件锁）一点释放时间。
const BACKOFF_STEP: Duration = Duration::from_secs(1);
const BUDGET_EXHAUSTED_MESSAGE: &str =
    "Sidecar exited unexpectedly too many times; automatic restart stopped";

/// 滑动窗口计数。
#[derive(Default)]
struct RestartBudget {
    recent: VecDeque<Instant>,
}

impl RestartBudget {
    /// 预算内返回这是窗口里的第几次（从 1 起），超了返回 `None` 且不记账。
    fn try_take(&mut self, now: Instant) -> Option<u32> {
        while let Some(first) = self.recent.front() {
            if now.duration_since(*first) < WINDOW {
                break;
            }
            self.recent.pop_front();
        }
        if self.recent.len() >= MAX_IN_WINDOW {
            return None;
        }
        self.recent.push_back(now);
        u32::try_from(self.recent.len()).ok()
    }
}

static BUDGET: LazyLock<Mutex<RestartBudget>> = LazyLock::new(Mutex::default);

fn backoff(attempt: u32) -> Duration {
    BACKOFF_STEP.saturating_mul(attempt)
}

/// 装到每一代 `SidecarManager` 上的崩溃回调。
pub(super) fn hook() -> CrashHook {
    Arc::new(|generation| {
        tokio::spawn(on_crash(generation));
    })
}

async fn on_crash(generation: u64) {
    let Some(state) = crate::host::try_app_state() else {
        return;
    };
    let Some(attempt) = begin(state, generation).await else {
        return;
    };
    tokio::time::sleep(backoff(attempt)).await;
    let _guard = state.sidecar_lifecycle_lock.lock().await;
    if *state.sidecar_lifecycle.read().await != SidecarLifecycle::restarting(attempt) {
        tracing::info!(
            attempt,
            "Sidecar auto-restart superseded by another restart"
        );
        return;
    }
    let outcome = crate::commands::sidecar::restart_sidecar_after_crash(state, attempt).await;
    tracing::info!(attempt, ?outcome, "Sidecar auto-restart finished");
}

/// 判定并记账：这一代确实是当前 `Ready` 的那一代才处理。返回本次的 attempt。
async fn begin(state: &AppState, generation: u64) -> Option<u32> {
    let _guard = state.sidecar_lifecycle_lock.lock().await;
    if *state.sidecar_lifecycle.read().await != SidecarLifecycle::ready(generation) {
        return None;
    }
    let taken = BUDGET
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .try_take(Instant::now());
    match taken {
        Some(attempt) => {
            tracing::warn!(
                generation,
                attempt,
                "Sidecar crashed; restarting automatically"
            );
            emit_sidecar_restarting(&state.sidecar_lifecycle, attempt).await;
            Some(attempt)
        }
        None => {
            tracing::error!(generation, "Sidecar crashed; restart budget exhausted");
            emit_sidecar_failed(
                &state.sidecar_lifecycle,
                codes::EXITED_UNEXPECTEDLY,
                BUDGET_EXHAUSTED_MESSAGE,
                true,
            )
            .await;
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budget_allows_three_then_refuses_within_window() {
        let mut budget = RestartBudget::default();
        let start = Instant::now();
        assert_eq!(budget.try_take(start), Some(1));
        assert_eq!(budget.try_take(start + Duration::from_secs(1)), Some(2));
        assert_eq!(budget.try_take(start + Duration::from_secs(2)), Some(3));
        assert_eq!(budget.try_take(start + Duration::from_secs(3)), None);
        // 拒绝不记账：窗口滑过第一次之后又能重启一次。
        assert_eq!(budget.try_take(start + WINDOW), Some(3));
    }

    #[test]
    fn budget_resets_after_quiet_window() {
        let mut budget = RestartBudget::default();
        let start = Instant::now();
        for _ in 0..MAX_IN_WINDOW {
            budget.try_take(start);
        }
        assert_eq!(
            budget.try_take(start + WINDOW + Duration::from_secs(1)),
            Some(1)
        );
    }

    #[test]
    fn backoff_grows_with_attempt() {
        assert_eq!(backoff(1), BACKOFF_STEP);
        assert_eq!(backoff(3), BACKOFF_STEP * 3);
    }
}
