//! 0.4.6 插件包裹：从独立插件窗口拖到主窗口（拖拽契约 §5）。
//!
//! - `chat.chip_drag` 的 `start` / `end` 走现有窗口中继（[`super::relay`]，挂钩在 [`relay_hook`]）：
//!   入口校验在 [`admit`]（start 必须带用户手势），[`flow::stamp_relay`] 在转主窗口前开 / 结宿主
//!   拖拽会话，删掉插件报的坐标，改写成宿主读系统光标算出的 `host_point`；
//! - `move` 不进中继：壳页每帧调 `plugin_chip_drag_poll`（[`shell::poll`]），宿主读光标、判光标下
//!   最上层根窗口，在主窗口内时按帧节流 `emit_to(main)`，不要应答；
//! - 壳页的取消与松手（Release）走 `plugin_chip_drag_signal`（[`shell::signal`]）。插件 iframe 收不到 iframe 外的
//!   pointerup（原型实测），所以松手以宿主读到的主键状态为准，落点只用宿主读到的光标。
//!
//! end 与 Release 的规则相同（[`judge_release`]）：核对宿主会话，读系统主键，仍按着就按伪造的结束
//! 处理，取消、不插入。end 不看手势（瞬时激活约 5 秒就失效，拖得慢会带不上）。两者谁先结束会话算谁。

pub(crate) mod auth;
mod errors;
#[cfg(feature = "gui")]
pub(crate) mod flow;
pub(crate) mod geometry;
#[cfg(feature = "gui")]
pub(crate) mod pointer;
#[cfg(feature = "gui")]
pub(crate) mod relay_hook;
pub(crate) mod session;
#[cfg(feature = "gui")]
pub(crate) mod shell;
pub(crate) mod types;

pub use types::*;

use std::time::Duration;

use serde_json::Value;

use super::codes;
use super::relay_types::PluginWindowRelayOutcome;
use crate::commands::error::SerializableError;
use crate::plugin::generated_workspace_protocol::methods;

/// 桥方法名，取自 workspace-bridge registry 的生成产物。
pub(crate) const CHAT_CHIP_DRAG_METHOD: &str = methods::CHAT_CHIP_DRAG;
pub(crate) const PHASE_PARAM: &str = "phase";
pub(crate) const PHASE_START: &str = "start";
pub(crate) const PHASE_END: &str = "end";
pub(crate) const DRAG_ID_PARAM: &str = "drag_id";
/// 宿主写入的落点（主窗口视口坐标；不在主窗口内为 `null`）。主窗口只认这个字段。
pub(crate) const HOST_POINT_PARAM: &str = "host_point";
/// 主窗口对 end 的应答里「已插入」的字段（`endPluginChipDrag` 的 `{ inserted }`）。
pub(crate) const INSERTED_RESULT_KEY: &str = "inserted";
/// 插件自报的坐标字段：转主窗口前一律删掉。
pub(crate) const PLUGIN_POINT_PARAMS: &[&str] = &["x", "y"];

/// 单次拖拽的总时长上限：超过就取消（契约 §3「单次拖拽超过时限」）。
/// 必须等于主窗口的 `PLUGIN_CHIP_DRAG_MAX_MS`（`src/features/chat/plugin-chip-drag/constants.ts`）：跨窗口松手落在主窗口同一个会话上。
pub(crate) const CHIP_DRAG_MAX_DURATION: Duration = Duration::from_secs(20);
/// 看门狗比上限多等一点，保证到点时会话一定已过期。
pub(crate) const CHIP_DRAG_WATCHDOG_SLACK: Duration = Duration::from_millis(250);
/// start / end 的中继时限：主窗口只查声明、更新预览，不该超过这个数；超时即取消、不重试。
pub(crate) const CHIP_DRAG_RELAY_TIMEOUT: Duration = Duration::from_secs(3);
/// 给主窗口投 `move` 的最小间隔（约 120 Hz，壳页每帧至多一次轮询）。
pub(crate) const MOVE_MIN_INTERVAL: Duration = Duration::from_millis(8);
/// `drag_id` 与信号 `reason` 的长度上限（代码式短字符串）。
pub(crate) const DRAG_ID_MAX_CHARS: usize = 64;
pub(crate) const REASON_MAX_CHARS: usize = 64;

/// 宿主自己发起取消时给主窗口的原因。
pub(crate) const REASON_SUPERSEDED: &str = "superseded";
pub(crate) const REASON_TIMEOUT: &str = "timeout";
pub(crate) const REASON_FORGED_END: &str = "forged_end";
pub(crate) const REASON_POINTER_UNAVAILABLE: &str = "pointer_unavailable";
/// 宿主确认松手时光标不在主窗口内。
pub(crate) const REASON_RELEASED_OUTSIDE: &str = "released_outside";
/// 宿主代发的落点主窗口没应答。
pub(crate) const REASON_RELAY_UNAVAILABLE: &str = "relay_unavailable";

/// 宿主确认松手后的处理（Release）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum ReleaseVerdict {
    /// 系统主键仍按着：伪造的松手，取消。
    Forged,
    /// 光标不在主窗口内（包括被插件窗口或别的窗口盖住）：取消。
    Outside,
    /// 落在主窗口内这一点：交主窗口插入。
    Drop(PluginChipDragPoint),
}

pub(crate) fn judge_release(
    primary_down: bool,
    main_point: Option<PluginChipDragPoint>,
) -> ReleaseVerdict {
    match (primary_down, main_point) {
        (true, _) => ReleaseVerdict::Forged,
        (false, None) => ReleaseVerdict::Outside,
        (false, Some(point)) => ReleaseVerdict::Drop(point),
    }
}

/// 会话已被别的路径结束（end / 另一信号 / 超时）：后到的信号回 `delivered: false`，不报错。
pub(crate) fn settled_elsewhere(fault: &session::SessionFault) -> bool {
    matches!(
        fault,
        session::SessionFault::Missing | session::SessionFault::Expired(_)
    )
}

/// 宿主代发给主窗口的落点参数（再经 [`with_host_point`] 写入落点）。
pub(crate) fn drop_params(drag_id: &str) -> Value {
    serde_json::json!({ PHASE_PARAM: PHASE_END, DRAG_ID_PARAM: drag_id })
}

/// 只许字母数字和 `_ . -`，非空且不超过 `max` 个字符。
pub(crate) fn is_token(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.chars().count() <= max
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

fn phase(params: &Value) -> Option<&str> {
    params.get(PHASE_PARAM)?.as_str()
}

/// 中继入口校验（`relay_policy::admit_method` 的 `chat.chip_drag` 分支）。
/// 只放行 `start` / `end`；start 必须带壳页核实过的用户手势。不核能力：主窗口按宿主给的
/// `plugin_id` 查清单 `chat_chips[]` 声明。
pub(crate) fn admit(
    params: &Value,
    user_activated: bool,
) -> Result<Option<&'static str>, SerializableError> {
    if !params.is_object() {
        return Err(codes::relay_invalid("params must be an object"));
    }
    match phase(params) {
        Some(PHASE_START) if !user_activated => Err(codes::activation_required()),
        Some(PHASE_START | PHASE_END) => Ok(None),
        _ => Err(codes::relay_invalid(PHASE_PARAM)),
    }
}

/// 这一条中继是不是拖拽的 end（在参数移交主窗前判定）。
pub(crate) fn is_drag_end(method: &str, params: &Value) -> bool {
    method == CHAT_CHIP_DRAG_METHOD && phase(params) == Some(PHASE_END)
}

/// end 插入成功才把主窗口拉到前台，方便用户接着在输入框里打字。start 不拉：
/// 拖拽中途把主窗口拉上来会盖住插件窗口；没插进去也不拉。
pub(crate) fn focuses_main(drag_end: bool, outcome: &PluginWindowRelayOutcome) -> bool {
    drag_end && drop_inserted(outcome)
}

/// 主窗口对 end 的应答是不是「已插入」：应答成功且 `{ inserted: true }`。
/// 宿主代发的落点（Release）据此回壳页 `inserted`。
pub(crate) fn drop_inserted(outcome: &PluginWindowRelayOutcome) -> bool {
    outcome.ok
        && outcome
            .result
            .as_ref()
            .and_then(|result| result.get(INSERTED_RESULT_KEY))
            .and_then(Value::as_bool)
            == Some(true)
}

/// 取并校验 `drag_id`。
fn drag_id(params: &Value) -> Result<String, SerializableError> {
    params
        .get(DRAG_ID_PARAM)
        .and_then(Value::as_str)
        .filter(|value| is_token(value, DRAG_ID_MAX_CHARS))
        .map(str::to_string)
        .ok_or_else(|| codes::relay_invalid(DRAG_ID_PARAM))
}

/// 删掉插件报的坐标，写入宿主算出的落点。
fn with_host_point(mut params: Value, point: Option<PluginChipDragPoint>) -> Value {
    if let Some(object) = params.as_object_mut() {
        for key in PLUGIN_POINT_PARAMS {
            object.remove(*key);
        }
        let value = point
            .and_then(|point| serde_json::to_value(point).ok())
            .unwrap_or(Value::Null);
        object.insert(HOST_POINT_PARAM.to_string(), value);
    }
    params
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
