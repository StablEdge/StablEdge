//! 插件窗口的登录闸门（用户 11-18 定：未登录时桌面上不出现任何插件窗口）。
//!
//! 插件窗口是宿主进程里的独立窗口，原先只跟账号作用域走：会话失效、被踢、页面重载后恢复失败
//! 这些只把主窗口切回登录页、不清账号身份的路径，会留下「登录页 + 插件窗口还开着」。现在：
//! - 闸门关着时，所有开窗入口的汇合点 `ops::open_declared` 一律拒绝（`PLUGIN_WINDOW_SIGNED_OUT`）；
//! - 关闸 = 关掉全部插件窗口 + 清掉随启动「本作用域已跑过」的记录，重新登录后按常驻名单再开；
//!   「本次运行内用户亲手关掉的窗口」不清，照旧不再拉起；
//! - 只有宿主自己确认已登录（有已保存身份、凭据 broker 持有会话、不在强制改密）时才开闸；
//!   没有账号登录能力的形态进了主界面就开。
//!
//! 关闸入口：退出登录、切账号作用域、撤销宿主会话、主窗口显示登录或改密页
//! （`plugin_window_auth_gate(false)`）。开闸入口：`resident::open_on_startup`。
//! 闸门对所有插件一视同仁，不按插件区分；只管能不能开、何时关，不碰建窗参数与透明外观。

use std::sync::{Mutex, MutexGuard};

#[cfg(feature = "gui")]
use super::codes;
use super::types::PluginWindowCloseReason;
#[cfg(feature = "gui")]
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use crate::state::AppState;

/// 闸门状态。`epoch` 每关一次闸加一：开闸前要先异步核对登录，核对期间若有人关过闸，
/// 这次开闸作废，免得「刚退出登录又被一个迟到的开闸请求打开」。
#[derive(Debug, Default)]
struct GateState {
    open: bool,
    epoch: u64,
}

impl GateState {
    #[cfg(feature = "gui")]
    fn open_with(&mut self, ticket: u64) -> bool {
        if self.epoch != ticket {
            return false;
        }
        self.open = true;
        true
    }

    /// 返回关闸前是否开着。
    fn close(&mut self) -> bool {
        self.epoch = self.epoch.wrapping_add(1);
        std::mem::take(&mut self.open)
    }
}

/// 进程启动时还没登录：闸门默认关着。
static GATE_STATE: Mutex<GateState> = Mutex::new(GateState {
    open: false,
    epoch: 0,
});

fn gate() -> MutexGuard<'static, GateState> {
    GATE_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 开窗汇合点 `ops::open_declared` 的第一道关：未登录一律拒绝，不分插件、不分入口。
#[cfg(feature = "gui")]
pub(super) fn require_signed_in() -> Result<(), SerializableError> {
    if gate().open {
        Ok(())
    } else {
        Err(codes::signed_out())
    }
}

/// 宿主眼里「已登录」的纯判定：三项缺一不可。强制改密页算未登录（用户 11-18 定）。
#[cfg(feature = "gui")]
pub(super) fn signed_in_from(
    has_identity: bool,
    has_session: bool,
    must_change_password: bool,
) -> bool {
    has_identity && has_session && !must_change_password
}

/// 按宿主状态判定是否已登录；不信前端的说法。
///
/// 没有账号登录能力的形态（个人版）没有登录页、也没有 broker 会话，主界面就是「已登录」：
/// 按会话判会让闸门永远关着、插件窗口一律打不开。
#[cfg(feature = "gui")]
pub(super) async fn host_signed_in(state: &AppState) -> bool {
    if !crate::flavor::caps::ACCOUNT_LOGIN {
        return true;
    }
    let session = state.credential_broker.snapshot().await;
    let must_change_password = session
        .as_ref()
        .is_some_and(|snapshot| snapshot.must_change_password);
    signed_in_from(
        super::autostart::signed_in(state),
        session.is_some(),
        must_change_password,
    )
}

/// 开闸凭据：在核对登录（[`host_signed_in`]）之前取。
#[cfg(feature = "gui")]
pub(super) fn ticket() -> u64 {
    gate().epoch
}

/// 凭 [`ticket`] 开闸；取凭据之后关过闸就不开，返回 `false`。
#[cfg(feature = "gui")]
pub(super) fn open_with(ticket: u64) -> bool {
    gate().open_with(ticket)
}

/// 关闸：先关门再关窗，关窗途中到达的开窗请求也会被拒。
pub(crate) fn close(reason: PluginWindowCloseReason) {
    let was_open = gate().close();
    super::autostart::forget_ran_scopes();
    super::cleanup::close_all(reason);
    if was_open {
        tracing::info!(?reason, "plugin window auth gate closed");
    }
}

#[cfg(all(test, feature = "gui"))]
#[path = "auth_gate_tests.rs"]
mod tests;
