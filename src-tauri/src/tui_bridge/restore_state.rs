//! 启动时「恢复上次登录」走到哪了：`auth.status` 没登录时带的 `restore`，终端客户端据此决定
//! 要不要等（以前只看 `logged_in`，分不清「正在恢复」和「没东西可恢复」，每次都等满上限）。
//!
//! 恢复由隐藏的前端做（见 [`super::auth`] 开头），宿主不参与，只在旁边记：
//! - 本机没有当前身份（`system.db` 里没有 `active_identity`，从没登录过）→ [`NOTHING`]；
//!   第一次查 `auth.status` 时看一次；
//! - 前端读钥匙串里的会话（`auth_load_session`）：没有 → [`NOTHING`]；读失败（钥匙串没有、
//!   锁着等）→ [`FAILED`]；读到了 → [`PENDING`]（接着探测、换企业，成了以后 broker 里有会话，
//!   `logged_in` 变 `true`）；
//! - 会话被清掉（`auth_clear_session`：恢复时发现会话已失效，或登出）→ [`NOTHING`]；
//! - 其余（前端还在选服务器、还没读）→ [`PENDING`]。
//!
//! 前端恢复到一半出错又没清会话（网络抖动等）时一直是 [`PENDING`]，客户端按原来的上限等。

use std::sync::atomic::{AtomicU8, Ordering};

use crate::state::AppState;

/// 恢复可能还在进行，值得等。
pub(super) const PENDING: &str = "pending";
/// 没有可恢复的会话。
pub(super) const NOTHING: &str = "none";
/// 读已存的会话失败（钥匙串不可用等），这次恢复不了。
pub(super) const FAILED: &str = "failed";

/// 记下的状态。`Unchecked` 只在进程刚起、还没人查过也没人读过会话时出现。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
enum State {
    Unchecked = 0,
    Pending = 1,
    Nothing = 2,
    Failed = 3,
}

impl State {
    fn from_raw(raw: u8) -> Self {
        [Self::Unchecked, Self::Nothing, Self::Failed]
            .into_iter()
            .find(|state| *state as u8 == raw)
            .unwrap_or(Self::Pending)
    }

    fn wire(self) -> &'static str {
        match self {
            Self::Nothing => NOTHING,
            Self::Failed => FAILED,
            Self::Unchecked | Self::Pending => PENDING,
        }
    }
}

pub(super) struct Tracker(AtomicU8);

impl Tracker {
    pub(super) const fn new() -> Self {
        Self(AtomicU8::new(State::Unchecked as u8))
    }

    fn set(&self, state: State) {
        self.0.store(state as u8, Ordering::SeqCst);
    }

    /// 前端读完一次已存会话。
    pub(super) fn loaded<T, E>(&self, result: &Result<Option<T>, E>) {
        self.set(match result {
            Ok(Some(_)) => State::Pending,
            Ok(None) => State::Nothing,
            Err(_) => State::Failed,
        });
    }

    /// 已存会话被清掉。
    pub(super) fn cleared(&self) {
        self.set(State::Nothing);
    }

    /// 报给客户端的值。还没查过时问一次 `has_identity`（只问这一次；读会话的结果先到就不问）。
    pub(super) fn reported(&self, has_identity: impl FnOnce() -> bool) -> &'static str {
        if State::from_raw(self.0.load(Ordering::SeqCst)) == State::Unchecked {
            let first = if has_identity() {
                State::Pending
            } else {
                State::Nothing
            };
            let _ = self.0.compare_exchange(
                State::Unchecked as u8,
                first as u8,
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
        }
        State::from_raw(self.0.load(Ordering::SeqCst)).wire()
    }
}

static TRACKER: Tracker = Tracker::new();

/// `auth_load_session` 读完调（结果原样传进来）。Me 没有这条命令。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn note_session_loaded<T, E>(result: &Result<Option<T>, E>) {
    TRACKER.loaded(result);
}

/// `auth_clear_session` 成功后调。Me 没有这条命令。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn note_session_cleared() {
    TRACKER.cleared();
}

/// `auth.status` 没登录时的 `restore`。读不了当前身份时按「有」算（宁可多等，不误判没东西可恢复）。
/// 只有 `auth_status.rs` 用；StablEdge Me 不编账号簇，`auth.status` 回本机身份（`account_gate`）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn reported(state: &AppState) -> &'static str {
    TRACKER.reported(|| !matches!(state.auth.load_active_identity(), Ok(None)))
}

#[cfg(test)]
#[path = "restore_state_tests.rs"]
mod tests;
