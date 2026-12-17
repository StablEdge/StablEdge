//! 会话模式：`turn.send` 的 `mode` 及同轮附带参数，对话记下的模式签名 ↔ 终端模式名。
//!
//! 签名不另存：宿主每次发送按请求字段自己算 `canonical_mode_signature` 写到对话上，这里只把
//! 终端的五种模式填成请求字段，映射同图形版 `src/entities/chat/modeTiers.ts::toWireChatMode`：
//!
//! | 终端 `mode` | `chat_mode` | `harness` | 签名 |
//! |---|---|---|---|
//! | `chat` | `chat` | false | `chat` |
//! | `plan` | `plan` | false | `plan` |
//! | `agent_lite` | `agent` | false | `agent:lite` |
//! | `agent_complex` | `agent` | true | `agent:complex` |
//! | `team`（只在办公室对话） | `agent` | false | `agent:team` |
//! | `task` | `agent` | false | `agent:task_builder` |
//!
//! 任务档（同图形版对话页任务档）另带 `task_builder = true` 与 `task_builder_context`，改图操作在桥里
//! 执行（`turn_task_graph.rs`）。办公室（`agent:team`）以团队绑定为准：绑了的对话只走
//! [`resolve_office`]，没绑的对话要 team 回 `TUI_BRIDGE_TEAM_NOT_OFFICE`。专注走 `focus.*` 方法，
//! `turn.send` 不接受 focus。
//!
//! 同轮附带参数（方案上下文、续跑、待办等）的解析与填请求在 [`options`]，这里原样再导出。

mod options;

// 办公室那一支只给 `team/offices.rs`（StablEdge Me 不编）和单测用。
#[cfg(any(test, not(feature = "me")))]
pub(super) use options::parse_office_options;
pub(super) use options::{parse_options, TurnOptions};

use super::account_gate;
use super::protocol::{codes, BridgeError};
use super::text::localized;

/// `turn.send` 的 `mode`、`threads.*` 返回的 `mode`（客户端 `tui/src/mode.rs` 同名常量）。
pub(super) mod names {
    pub const CHAT: &str = "chat";
    pub const PLAN: &str = "plan";
    pub const AGENT_LITE: &str = "agent_lite";
    pub const AGENT_COMPLEX: &str = "agent_complex";
    pub const TASK: &str = "task";
    /// 任务档的别名（签名里的写法），`turn.send` 同样认。
    pub const TASK_BUILDER: &str = "task_builder";
    /// 下面两个只出现在 `threads.*` 的返回里；`turn.send` 传它们回 `MODE_UNSUPPORTED`。
    pub const FOCUS: &str = "focus";
    /// 办公室：`turn.send` 只在绑了团队的对话上接受（[`super::resolve_office`]）。
    pub const TEAM: &str = "team";
}

/// 宿主 `request/mode_signature.rs` 写进 `thread.mode_signature` 的值。
mod signatures {
    pub const CHAT: &str = "chat";
    pub const PLAN: &str = "plan";
    pub const AGENT_LITE: &str = "agent:lite";
    pub const AGENT_COMPLEX: &str = "agent:complex";
    pub const TASK: &str = "agent:task_builder";
    pub const FOCUS: &str = "agent:focus";
    pub const TEAM: &str = "agent:team";
}

/// `SendMessageRequest.chat_mode` 的线上值。
const WIRE_CHAT: &str = "chat";
const WIRE_PLAN: &str = "plan";
const WIRE_AGENT: &str = "agent";

/// 提示文案的键（`src/i18n/locales/<lang>/tui.json` 的 `mode` 组），渲染见 `tui_bridge::text`。
pub(super) mod keys {
    pub const FOCUS_UNSUPPORTED: &str = "tui:mode.focusUnsupported";
    pub const FOCUS_THREAD_NEEDS_MODE: &str = "tui:mode.focusThreadNeedsMode";
    /// `{{mode}}`：不认识的模式名。
    pub const UNKNOWN: &str = "tui:mode.unknown";
    pub const RESUME_NEEDS_COMPLEX: &str = "tui:mode.resumeNeedsComplex";
    /// `{{name}}`：格式不对的参数名。
    pub const BAD_PARAM: &str = "tui:mode.badParam";
    /// `{{count}}`：上限。
    pub const TOO_MANY_TODOS: &str = "tui:mode.tooManyTodos";
    /// `{{status}}`：不认识的状态。
    pub const BAD_TODO_STATUS: &str = "tui:mode.badTodoStatus";
}

fn unsupported(key: &str) -> BridgeError {
    localized(codes::MODE_UNSUPPORTED, key, &[])
}

fn bad_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, keys::BAD_PARAM, &[("name", name)])
}

/// 没绑办公室的对话要了团队模式（错误码经登记点取，StablEdge Me 按不认识的模式回）。
fn not_office() -> BridgeError {
    account_gate::not_office_error()
}

/// 终端能发的五种模式。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TurnMode {
    Chat,
    Plan,
    AgentLite,
    AgentComplex,
    /// 办公室：只由 [`resolve_office`] 得出。
    Team,
    /// 对话页任务档：模型经改图工具搭任务（多任务），草稿落在会话里。
    Task,
}

impl TurnMode {
    /// 新对话的缺省模式：同图形版 `chatState.ts::DEFAULT_CHAT_MODE`（agent = Lite）。
    pub const DEFAULT: Self = Self::AgentLite;

    pub fn name(self) -> &'static str {
        match self {
            Self::Chat => names::CHAT,
            Self::Plan => names::PLAN,
            Self::AgentLite => names::AGENT_LITE,
            Self::AgentComplex => names::AGENT_COMPLEX,
            Self::Team => names::TEAM,
            Self::Task => names::TASK,
        }
    }

    pub fn signature(self) -> &'static str {
        match self {
            Self::Chat => signatures::CHAT,
            Self::Plan => signatures::PLAN,
            Self::AgentLite => signatures::AGENT_LITE,
            Self::AgentComplex => signatures::AGENT_COMPLEX,
            Self::Team => signatures::TEAM,
            Self::Task => signatures::TASK,
        }
    }

    fn chat_mode(self) -> &'static str {
        match self {
            Self::Chat => WIRE_CHAT,
            Self::Plan => WIRE_PLAN,
            Self::AgentLite | Self::AgentComplex | Self::Task => WIRE_AGENT,
            Self::Team => WIRE_AGENT,
        }
    }

    /// `turn.send` 的 `mode` 参数：五种之一（任务档也认 `task_builder`）；专注回 `MODE_UNSUPPORTED`；
    /// 这里只管没绑办公室的对话，`team` 回 `TUI_BRIDGE_TEAM_NOT_OFFICE`。
    pub fn from_name(name: &str) -> Result<Self, BridgeError> {
        match name {
            names::CHAT => Ok(Self::Chat),
            names::PLAN => Ok(Self::Plan),
            names::AGENT_LITE => Ok(Self::AgentLite),
            names::AGENT_COMPLEX => Ok(Self::AgentComplex),
            names::TASK | names::TASK_BUILDER => Ok(Self::Task),
            names::FOCUS => Err(unsupported(keys::FOCUS_UNSUPPORTED)),
            names::TEAM => Err(not_office()),
            other => Err(localized(
                codes::BAD_REQUEST,
                keys::UNKNOWN,
                &[("mode", other)],
            )),
        }
    }
}

/// 对话上记下的模式。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Remembered {
    Mode(TurnMode),
    Focus,
    Team,
    /// 没发过、老格式签名或认不出。
    Unknown,
}

pub(super) fn remembered(signature: Option<&str>) -> Remembered {
    match signature.map(str::trim) {
        Some(signatures::CHAT) => Remembered::Mode(TurnMode::Chat),
        Some(signatures::PLAN) => Remembered::Mode(TurnMode::Plan),
        Some(signatures::AGENT_LITE) => Remembered::Mode(TurnMode::AgentLite),
        Some(signatures::AGENT_COMPLEX) => Remembered::Mode(TurnMode::AgentComplex),
        Some(signatures::TASK) => Remembered::Mode(TurnMode::Task),
        Some(signatures::FOCUS) => Remembered::Focus,
        Some(signatures::TEAM) => Remembered::Team,
        _ => Remembered::Unknown,
    }
}

/// `threads.list` / `threads.messages` 的 `mode`：没记过或认不出为 `None`（客户端按缺省 Lite）。
pub(super) fn mode_name(signature: Option<&str>) -> Option<&'static str> {
    match remembered(signature) {
        Remembered::Mode(mode) => Some(mode.name()),
        Remembered::Focus => Some(names::FOCUS),
        Remembered::Team => Some(names::TEAM),
        Remembered::Unknown => None,
    }
}

/// 这一轮用哪个模式：参数给的 > 对话记下的 > 缺省 Lite。
///
/// 只管没绑办公室的对话（记着 `agent:team` 却已解绑的回 `TUI_BRIDGE_TEAM_NOT_OFFICE`）。
/// 专注对话不带 `mode` 也拒绝——按缺省发出去会把对话签名静默改成 Lite。任务档对话同普通模式：
/// 参数可以换档。
pub(super) fn resolve(
    requested: Option<&str>,
    signature: Option<&str>,
) -> Result<TurnMode, BridgeError> {
    match (requested, remembered(signature)) {
        (_, Remembered::Team) => Err(not_office()),
        (Some(name), _) => TurnMode::from_name(name),
        (None, Remembered::Mode(mode)) => Ok(mode),
        (None, Remembered::Focus) => Err(unsupported(keys::FOCUS_THREAD_NEEDS_MODE)),
        (None, Remembered::Unknown) => Ok(TurnMode::DEFAULT),
    }
}

/// 办公室对话（绑了团队）这一轮的模式：不带 `mode` 或带 `team` 都是团队模式；显式要别的模式回
/// `TUI_BRIDGE_TEAM_MODE_CONFLICT`（不认识的名字也算，办公室里没有第二种模式）。
/// StablEdge Me 没有办公室，只有单测调。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn resolve_office(requested: Option<&str>) -> Result<TurnMode, BridgeError> {
    match requested {
        None | Some(names::TEAM) => Ok(TurnMode::Team),
        Some(_) => Err(account_gate::office_mode_conflict_error()),
    }
}

#[cfg(test)]
#[path = "mode_tests.rs"]
mod tests;
