//! 会话模式（与宿主 `src-tauri/src/tui_bridge/mode.rs` 同名常量，改名两边一起改）。
//!
//! 终端支持五种：Agent Lite、Agent Complex、对话、计划、任务；名字和说明复用图形版 `chat:mode.*` 的键。
//! 任务档的改图在宿主执行，终端逐行显示（`taskmode`）。办公室对话只读；专注由 `/focus` 管，这里只认出它。

use crate::i18n::t;

/// `turn.send` 的 `mode`、`threads.*` 返回的 `mode`。
pub mod names {
    pub const CHAT: &str = "chat";
    pub const PLAN: &str = "plan";
    pub const AGENT_LITE: &str = "agent_lite";
    pub const AGENT_COMPLEX: &str = "agent_complex";
    pub const TASK: &str = "task";
    pub const FOCUS: &str = "focus";
    pub const TEAM: &str = "team";
}

/// `/mode <名>` 认的短名（另外也认 [`names`] 和当前语言的模式名）。
const SHORT_LITE: &str = "lite";
const SHORT_COMPLEX: &str = "complex";
/// sidecar 判定 Complex 真正生效时发的帧（没有它就是静默回落成了 Lite）。
pub const FRAME_HARNESS_PLAN: &str = crate::protocol::frames::HARNESS_PLAN;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Mode {
    /// 新对话的缺省：同图形版 `chatState.ts::DEFAULT_CHAT_MODE`（agent = Lite）。
    #[default]
    AgentLite,
    AgentComplex,
    Chat,
    Plan,
    /// 对话页任务档：模型经改图工具搭任务中心的任务。
    Task,
}

impl Mode {
    /// 浮层和 Ctrl+P 轮换的顺序：同图形版 `ChatModeSelector`（agent、complex、chat、plan、task）。
    pub const ALL: [Mode; 5] = [
        Mode::AgentLite,
        Mode::AgentComplex,
        Mode::Chat,
        Mode::Plan,
        Mode::Task,
    ];

    pub fn wire(self) -> &'static str {
        match self {
            Self::AgentLite => names::AGENT_LITE,
            Self::AgentComplex => names::AGENT_COMPLEX,
            Self::Chat => names::CHAT,
            Self::Plan => names::PLAN,
            Self::Task => names::TASK,
        }
    }

    pub fn from_wire(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.wire() == name)
    }

    /// 图形版的语言键（名字、说明）。写全字面量，静态检查才认得出。
    fn keys(self) -> (&'static str, &'static str) {
        match self {
            Self::AgentLite => ("chat:mode.agentLite.label", "chat:mode.agentLite.desc"),
            Self::AgentComplex => (
                "chat:mode.agentComplex.label",
                "chat:mode.agentComplex.desc",
            ),
            Self::Chat => ("chat:mode.chat.label", "chat:mode.chat.desc"),
            Self::Plan => ("chat:mode.plan.label", "chat:mode.plan.desc"),
            Self::Task => ("chat:mode.task.label", "chat:mode.task.desc"),
        }
    }

    pub fn label(self) -> String {
        t(self.keys().0)
    }

    pub fn desc(self) -> String {
        t(self.keys().1)
    }

    pub fn index(self) -> usize {
        Self::ALL.iter().position(|m| *m == self).unwrap_or(0)
    }

    /// Ctrl+P：下一种。
    pub fn next(self) -> Self {
        Self::ALL[(self.index() + 1) % Self::ALL.len()]
    }

    /// `/mode` 的参数：`lite` / `complex` / 线上名 / 当前语言的模式名（不分大小写）。
    pub fn parse(arg: &str) -> Option<Self> {
        let arg = arg.trim().to_lowercase();
        match arg.as_str() {
            SHORT_LITE => return Some(Self::AgentLite),
            SHORT_COMPLEX => return Some(Self::AgentComplex),
            _ => {}
        }
        Self::ALL
            .into_iter()
            .find(|m| m.wire() == arg || m.label().to_lowercase() == arg)
    }
}

/// 对话记下的模式（`threads.messages` / `threads.list` 的 `mode`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ThreadMode {
    Mode(Mode),
    /// 下面两种不在 `/mode` 里：办公室按团队发（`/office`），专注交给 `/focus`。
    Team,
    Focus,
}

impl ThreadMode {
    /// 没记过或认不出为 `None`（按缺省 Lite）。
    pub fn from_wire(name: Option<&str>) -> Option<Self> {
        match name? {
            names::TEAM => Some(Self::Team),
            names::FOCUS => Some(Self::Focus),
            other => Mode::from_wire(other).map(Self::Mode),
        }
    }

    /// 只读对话的说明（能发的为 `None`）。
    pub fn read_only_reason(self) -> Option<String> {
        match self {
            // 办公室终端可写（支3）：模式由宿主按团队绑定定，见 `app::mode::mode_param`。
            Self::Team => None,
            Self::Mode(_) | Self::Focus => None,
        }
    }

    /// 状态栏上只读对话显示的模式名。
    pub fn label(self) -> String {
        match self {
            Self::Mode(mode) => mode.label(),
            Self::Focus => t("chat:mode.focus.label"),
            Self::Team => t("tui:mode.teamLabel"),
        }
    }
}

/// 轮末要不要提示「本轮按 Lite 执行」：发的是 Complex、正常结束（没中止、没出错），流里却没见
/// `harness_plan`——sidecar 的 Complex 开关没开或复杂度门槛没过时会静默按 Lite 跑。
pub fn fell_back_to_lite(sent: Mode, saw_harness_plan: bool, ended_normally: bool) -> bool {
    sent == Mode::AgentComplex && ended_normally && !saw_harness_plan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_names_round_trip() {
        for mode in Mode::ALL {
            assert_eq!(Mode::from_wire(mode.wire()), Some(mode));
            assert_eq!(
                ThreadMode::from_wire(Some(mode.wire())),
                Some(ThreadMode::Mode(mode))
            );
        }
        assert_eq!(Mode::from_wire("task"), Some(Mode::Task));
        assert_eq!(
            ThreadMode::from_wire(Some("task")),
            Some(ThreadMode::Mode(Mode::Task))
        );
        assert_eq!(
            ThreadMode::from_wire(Some("focus")),
            Some(ThreadMode::Focus)
        );
        assert_eq!(ThreadMode::from_wire(None), None);
        assert_eq!(ThreadMode::from_wire(Some("weird")), None);
    }

    #[test]
    fn default_is_lite_and_cycle_covers_all() {
        assert_eq!(Mode::default(), Mode::AgentLite);
        let mut seen = vec![Mode::default()];
        let mut m = Mode::default();
        for _ in 1..Mode::ALL.len() {
            m = m.next();
            seen.push(m);
        }
        assert_eq!(seen, Mode::ALL.to_vec());
        assert_eq!(m.next(), Mode::AgentLite);
    }

    #[test]
    fn parse_accepts_short_wire_and_label() {
        assert_eq!(Mode::parse("Complex"), Some(Mode::AgentComplex));
        assert_eq!(Mode::parse("lite"), Some(Mode::AgentLite));
        assert_eq!(Mode::parse("plan"), Some(Mode::Plan));
        assert_eq!(Mode::parse(&Mode::Chat.label()), Some(Mode::Chat));
        assert_eq!(Mode::parse("task"), Some(Mode::Task));
        assert_eq!(Mode::parse("turbo"), None);
    }

    #[test]
    fn read_only_only_for_team() {
        assert!(ThreadMode::Team.read_only_reason().is_none());
        assert!(ThreadMode::Mode(Mode::Task).read_only_reason().is_none());
        assert!(ThreadMode::Focus.read_only_reason().is_none());
        assert!(ThreadMode::Mode(Mode::Plan).read_only_reason().is_none());
    }

    #[test]
    fn complex_fallback_detection() {
        assert!(fell_back_to_lite(Mode::AgentComplex, false, true));
        assert!(!fell_back_to_lite(Mode::AgentComplex, true, true));
        assert!(!fell_back_to_lite(Mode::AgentComplex, false, false));
        assert!(!fell_back_to_lite(Mode::AgentLite, false, true));
    }
}
