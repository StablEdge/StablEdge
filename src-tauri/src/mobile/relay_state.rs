//! 中转状态的快照与广播（`mobile_relay_state` 事件，冷启动用 `mobile_relay_state_get` 补读）。
//!
//! 每次 [`begin`] / [`end`] 换一代：被 abort 的旧控制任务可能在最后一个 await 之前还会报一次状态，
//! 带旧代号的上报一律丢弃，面板不会在「已关闭」之后又跳回「在线」。
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use super::events::{MobileRelayState, MobileRelayStatePayload};
use super::relay::codes::MOBILE_RELAY_REVOKED;
use super::relay::control::RelayStatus;
use crate::ipc::constants::events;

static CURRENT: LazyLock<Mutex<MobileRelayStatePayload>> = LazyLock::new(Mutex::default);
static GENERATION: AtomicU64 = AtomicU64::new(0);

/// 当前快照（前端 listen 之后立即补读一次）。图形版 `mobile_relay_state_get` 命令与终端桥
/// `mobile.status` 经 [`super::relay_switch::state`] 读。
pub(super) fn current() -> MobileRelayStatePayload {
    CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// 开始一轮启动：换新代号并广播 connecting，返回本轮代号（交给控制任务的状态回调）。
pub(super) fn begin() -> u64 {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    publish(generation, payload(MobileRelayState::Connecting, None));
    generation
}

/// 中转停下（关开关 / 换地址 / 监听器关闭）：作废当前代号并广播 disabled。
pub(super) fn end() {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    publish(generation, payload(MobileRelayState::Disabled, None));
}

/// 本轮启动没能起来就结束（钥匙串不可用等）：广播 error，代号不变。
pub(super) fn fail(generation: u64, code: &'static str) {
    publish(generation, payload(MobileRelayState::Error, Some(code)));
}

/// 控制任务的状态回调。
pub(super) fn report(generation: u64, status: RelayStatus) {
    if matches!(status, RelayStatus::Online) {
        // 控制连接上线：rv 可能刚换过，给在线手机补推会合信息。
        super::relay_ticket::kick();
    }
    publish(generation, from_status(status));
}

fn payload(state: MobileRelayState, code: Option<&str>) -> MobileRelayStatePayload {
    MobileRelayStatePayload {
        state,
        code: code.map(str::to_owned),
    }
}

/// 控制循环状态 → 面板状态：被中转作废单列 revoked，其它停止原因都是 error。
pub(super) fn from_status(status: RelayStatus) -> MobileRelayStatePayload {
    match status {
        RelayStatus::Online => payload(MobileRelayState::Online, None),
        RelayStatus::Retrying { code } => payload(MobileRelayState::Backoff, Some(code)),
        RelayStatus::Stopped { code } if code == MOBILE_RELAY_REVOKED => {
            payload(MobileRelayState::Revoked, Some(code))
        }
        RelayStatus::Stopped { code } => payload(MobileRelayState::Error, Some(code)),
    }
}

/// 代号过期或状态没变时不更新、不广播；返回是否真的换了快照。
fn store(generation: u64, next: MobileRelayStatePayload) -> bool {
    if generation != GENERATION.load(Ordering::SeqCst) {
        return false;
    }
    let mut current = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    if *current == next {
        return false;
    }
    *current = next;
    true
}

fn publish(generation: u64, next: MobileRelayStatePayload) {
    // 先写快照再 emit（docs/events.md §5 顺序契约）。
    if !store(generation, next.clone()) {
        return;
    }
    tracing::info!(state = ?next.state, code = ?next.code, "mobile relay state");
    // 经宿主上下文发：图形版到窗口，纯终端宿主到进程内订阅方；宿主未登记时只更新快照。
    if let Err(error) = crate::host::emit(events::MOBILE_RELAY_STATE, next) {
        tracing::debug!(%error, "mobile relay state event not delivered");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::relay::codes::{MOBILE_RELAY_REPLACED, MOBILE_RELAY_UNREACHABLE};

    #[test]
    fn statuses_map_to_panel_states() {
        assert_eq!(
            from_status(RelayStatus::Online),
            payload(MobileRelayState::Online, None)
        );
        let backoff = from_status(RelayStatus::Retrying {
            code: MOBILE_RELAY_UNREACHABLE,
        });
        assert_eq!(backoff.state, MobileRelayState::Backoff);
        assert_eq!(backoff.code.as_deref(), Some(MOBILE_RELAY_UNREACHABLE));
        let revoked = from_status(RelayStatus::Stopped {
            code: MOBILE_RELAY_REVOKED,
        });
        assert_eq!(revoked.state, MobileRelayState::Revoked);
        let error = from_status(RelayStatus::Stopped {
            code: MOBILE_RELAY_REPLACED,
        });
        assert_eq!(error.state, MobileRelayState::Error);
        assert_eq!(error.code.as_deref(), Some(MOBILE_RELAY_REPLACED));
    }

    #[test]
    fn stale_generations_and_repeats_are_dropped() {
        // 只验快照：代号过期与重复状态都不写。
        let first = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        assert!(store(first, payload(MobileRelayState::Connecting, None)));
        assert!(!store(first, payload(MobileRelayState::Connecting, None)));
        let second = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        assert!(!store(first, payload(MobileRelayState::Online, None)));
        assert!(store(second, payload(MobileRelayState::Disabled, None)));
        assert_eq!(current().state, MobileRelayState::Disabled);
    }

    #[test]
    fn payload_serializes_lowercase_state() {
        let json = serde_json::to_value(payload(
            MobileRelayState::Backoff,
            Some(MOBILE_RELAY_UNREACHABLE),
        ))
        .unwrap();
        assert_eq!(json["state"], "backoff");
        assert_eq!(json["code"], MOBILE_RELAY_UNREACHABLE);
    }
}
