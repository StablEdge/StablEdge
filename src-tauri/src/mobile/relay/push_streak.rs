//! 推送句柄的 `bad_signature` 连续计数（relay-service.md §1.2）：进程内、按 `push_id` 记。
//!
//! 每次 send 本身已对 `stale_timestamp` 校时重签；校时后仍回 401 `bad_signature` 说明 push_secret
//! 和中转对不上。同一句柄连续 [`PUSH_BAD_SIGNATURE_STREAK_MAX`] 次就不再自动发，按句柄失效处理
//! （调用方走与 410 相同的 `mark_gone` 路径，等手机重报 token）；任何一次成功都清零。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use super::push_constants::PUSH_BAD_SIGNATURE_STREAK_MAX;
use super::push_send::SendOutcome;
use super::sign::mask;

static STREAKS: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Mutex::default);

fn streaks() -> std::sync::MutexGuard<'static, HashMap<String, u32>> {
    STREAKS.lock().unwrap_or_else(|e| e.into_inner())
}

/// 按本次结果更新计数；`bad_signature` 表示这次的终态是 401 `bad_signature`。
/// 达到上限时把 `Dropped` 升级成 `Gone`，并清掉计数（句柄随后被删）。
pub(super) fn settle(push_id: &str, outcome: SendOutcome, bad_signature: bool) -> SendOutcome {
    match outcome {
        SendOutcome::Sent | SendOutcome::Gone => {
            streaks().remove(push_id);
            outcome
        }
        SendOutcome::Dropped(_) if bad_signature => {
            let mut map = streaks();
            let count = map.entry(push_id.to_owned()).or_insert(0);
            *count += 1;
            if *count < PUSH_BAD_SIGNATURE_STREAK_MAX {
                return outcome;
            }
            map.remove(push_id);
            tracing::warn!(
                handle = %mask(push_id),
                streak = PUSH_BAD_SIGNATURE_STREAK_MAX,
                "mobile relay push: repeated bad_signature; treating handle as gone"
            );
            SendOutcome::Gone
        }
        SendOutcome::Dropped(_) => outcome,
    }
}

#[cfg(test)]
#[path = "push_streak_tests.rs"]
mod tests;
