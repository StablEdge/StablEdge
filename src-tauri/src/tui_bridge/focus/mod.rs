//! 终端版专注：FocusSession runner 与 `focus.*` 桥方法。
//!
//! 图形版的专注由前端编排（`src/features/focus/`）：前端起宿主盯梢、攒批、截图、发轮次。终端版
//! 没有前端，这些事由宿主里的 runner 做，宿主盯梢、截图、终端片段都复用图形版那一套：
//!
//! - [`methods`]：开始 / 增删 / 改屏蔽 / 结束 / 查状态；[`pick`]：弹宿主小窗选屏幕和窗口、列终端；
//! - [`registry`]：会话登记表（每条对话最多一个会话），会话里单个目标的种类与线上形状在 [`entry`]；
//!   [`routing`]：宿主盯梢事件路由进会话；
//! - [`runner`]：每个会话一个循环看 [`gate`]（攒批与闸门，常量照抄 `focusAutoTurn.ts`），到点由
//!   [`fire`] 截图、拼正文（[`body`]）、走 `turn.send` 同一条路发一轮；
//! - [`self_pids`] / [`masks`]：自激排除——终端版自己所在的那扇顶层窗口不能盯（同进程的其他窗口照常可盯，
//!   取不到它时退回按进程排除），盯显示器时每帧遮掉它；
//! - [`limits`]：终端 16、视觉目标 8、工作要求 8000 字、蒙版 16 块；[`probe`]：能力探测。
//!
//! 没开 `focus-screen`（纯终端宿主）时视觉目标在核对时就被拒（`screen_unsupported`），取帧、截图、
//! 逐帧蒙版、窗口枚举都不编译；会话里不会出现视觉目标。
//!
//! 与图形版互斥：任何图形版盯梢在跑时 `focus.start` 回 `TUI_BRIDGE_FOCUS_ACTIVE`；runner 有会话时
//! 图形版的开始盯梢命令回 `FOCUS_TUI_ACTIVE`（`commands::focus::ensure_tui_not_focusing`）。
//!
//! 文案一律走文案键（[`keys`]），线上形状见 `docs/events.md` §7A「专注」。

mod body;
mod entry;
mod fire;
mod gate;
mod keys;
mod limits;
mod lost;
#[cfg(feature = "focus-screen")]
mod masks;
mod methods;
mod params;
mod pick;
#[cfg(feature = "focus-screen")]
mod pick_screen;
mod probe;
mod registry;
mod routing;
mod runner;
mod self_pids;
mod targets;

use std::sync::Arc;

use serde_json::Value;

use super::connection::Connection;
use super::protocol::{codes, methods as wire, BridgeResult};
use super::text::localized;
use super::LOG_TARGET;
use crate::commands::agent::constants::defaults::DEFAULT_CHAT_MODE;
use crate::commands::agent::request::SendMessageRequest;

/// 归这里分派的方法名前缀。
pub(super) const METHOD_PREFIX: &str = "focus.";

/// `hello.host.capabilities` 里专注这一段，字面值逐字照抄 tui `protocol/host_info.rs`，以后只增不改。
/// 宿主一旦列了清单，没列的客户端一律当不支持，所以专注也列上（听写在终端里还没有入口，不列）。
const TERMINAL_CAPABILITY: &str = "focus.terminal";
/// 屏幕与窗口专注：只在 `focus-screen` feature 下列，纯终端宿主 `stabledge-host` 不列（Q-238 甲）。
const SCREEN_CAPABILITIES: [&str; 2] = ["focus.screen", "focus.window"];

/// 专注的能力串（`host_caps::SECTIONS` 第一段）：盯终端，开了 `focus-screen` 再加屏幕与窗口。
pub(super) fn capabilities() -> Vec<&'static str> {
    let mut list = vec![TERMINAL_CAPABILITY];
    if cfg!(feature = "focus-screen") {
        list.extend(SCREEN_CAPABILITIES);
    }
    list
}

pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    match method {
        wire::FOCUS_CAPABILITIES => Ok(probe::capabilities_fresh().await),
        wire::FOCUS_TERMINALS_LIST => pick::terminals_list().await,
        wire::FOCUS_PICK => pick::pick(params).await,
        wire::FOCUS_START => methods::start(conn, params).await,
        wire::FOCUS_ADD => methods::add(params).await,
        wire::FOCUS_REMOVE => methods::remove(params).await,
        wire::FOCUS_UPDATE => methods::update(params).await,
        wire::FOCUS_STOP => methods::stop(params),
        wire::FOCUS_STATUS => methods::status(params),
        other => Err(localized(
            codes::UNKNOWN_METHOD,
            keys::UNKNOWN_METHOD,
            &[("method", other)],
        )),
    }
}

/// 没开 `focus-screen`（纯终端宿主）时，要屏幕或窗口的请求（`focus.pick`、带视觉目标的
/// `focus.start` / `focus.add`）一律回 `TUI_BRIDGE_UNSUPPORTED`；终端专注照常。
#[cfg(not(feature = "focus-screen"))]
pub(super) fn screen_unsupported() -> super::protocol::BridgeError {
    localized(
        codes::UNSUPPORTED,
        super::text::keys::FOCUS_SCREEN_UNSUPPORTED,
        &[],
    )
}

/// 有没有任何一条对话在专注（图形版据此拒绝开盯梢，经 `tui_bridge::focus_runner_active` 导出）。
pub(crate) fn any_active() -> bool {
    registry::any_active()
}

/// 这条对话是不是正在专注（`turn.send` 据此跳过模式校验）。
pub(super) fn is_active(thread_id: &str) -> bool {
    registry::is_active(thread_id)
}

/// 专注中用户自己发的一句：带上 focus head，模式按 agent（签名 `agent:focus`）。
pub(super) fn apply_manual_focus(thread_id: &str, request: &mut SendMessageRequest) {
    if let Some(head) = registry::with_session(thread_id, |s| s.focus_head()) {
        request.chat_mode = Some(DEFAULT_CHAT_MODE.to_owned());
        request.focus = Some(head);
    }
}

/// 连接断开：停掉它发起的专注（没人看着的自动轮次不该继续跑）。
pub(super) fn on_disconnect(conn: &Arc<Connection>) {
    let threads = registry::threads_owned_by(conn);
    for thread_id in &threads {
        runner::end(thread_id, runner::END_DISCONNECTED);
    }
    if !threads.is_empty() {
        tracing::info!(
            target: LOG_TARGET,
            sessions = threads.len(),
            "tui focus stopped on disconnect"
        );
    }
}

/// `hello.focus` / `capabilities.list.focus`（30 秒缓存）。
pub(super) async fn capabilities_cached() -> Value {
    probe::capabilities_cached().await
}

/// 实测能不能截屏幕、截窗口（与 `hello.focus` 同一份 30 秒缓存），给图形版选择弹窗用（经
/// `tui_bridge::focus_capture_probe` 导出到 `commands::focus`）。不经过终端版的产品范围门：Linux 上
/// 终端版不提供屏幕和窗口，图形版提供。不可用时是原因值（`no_display` / `no_window` / `capture_failed`）。
#[cfg(feature = "focus-screen")]
pub(crate) async fn capture_probe() -> (probe::Probe, probe::Probe) {
    probe::capture_probe().await
}
