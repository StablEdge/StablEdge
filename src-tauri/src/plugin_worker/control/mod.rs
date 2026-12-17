//! 宿主 → 插件 Worker 的控制面（`control.*` 宿主专用方法）。
//!
//! - [`turns`]：记录每一轮（thread, stream）里 Agent 调用过哪些插件 Worker，轮次结束时
//!   给它们发 `control.turn_end`（Q319）。
//! - [`cards`]：插件 pc.* 以 `control.state == "paused"` 返回时，宿主把插件的
//!   `resume_token` 收进内存表、换成宿主生成的 `card_id`，供对话里的「继续」卡片使用（Q312 乙）。
//! - [`notify`]：以 `origin = host` 构造请求，只发给仍在运行的 Worker 进程。
//! - [`agent_event`]：把 Agent 对插件的动作（本轮开始、`invoke_action` / `capture_view` 的结果）
//!   以 `control.agent_event` 推给获授 `agent.events` 的 Worker（插件平台 7c-3）。
//!
//! 几张表都只在内存里：应用重启即清空，Worker 的 token 本来也随进程一起失效。

pub mod agent_event;
pub mod agent_event_throttle;
pub mod cards;
pub mod notify;
pub mod resume;
pub mod turns;

use std::time::Duration;

/// 宿主专用方法名。插件要在 manifest `workers[].host_only_methods` 里声明才会收到。
pub const METHOD_TURN_END: &str = "control.turn_end";
pub const METHOD_STATUS: &str = "control.status";
pub const METHOD_RESUME: &str = "control.resume";
pub const METHOD_AGENT_EVENT: &str = "control.agent_event";

/// 宿主控制调用的超时；不重试。
pub const CONTROL_TIMEOUT_MS: u64 = 2_000;
/// `control.turn_end` 等 Worker 进程槽位锁（slot.lock）的上限。正在跑的调用（如挂起
/// 等用户点「继续」的 pc.*）一直占着锁时，超时就放弃这次通知、不重试：turn_end 只是
/// 尽力送达，挂起的调用在用户点继续后一律返回 USER_RESUMED，插件不依赖它。
pub const TURN_END_LOCK_TIMEOUT: Duration = Duration::from_secs(3);
/// `control.agent_event` 不等槽位锁：Worker 正在处理别的调用时直接丢弃这条，不排队、不拖住 Agent。
pub const AGENT_EVENT_LOCK_TIMEOUT: Duration = Duration::ZERO;
/// 每个 Worker 每个窗口最多推几条 Agent 事件；超出的丢弃，计入下一条的 `dropped_count`。
pub const AGENT_EVENT_MAX_PER_WINDOW: u32 = 10;
pub const AGENT_EVENT_WINDOW: Duration = Duration::from_secs(1);
/// 节流表最多记几个 Worker。
pub const MAX_AGENT_EVENT_WORKERS: usize = 256;
/// 卡片表项寿命，与插件侧 resume_token 的 TTL 一致。
pub const CARD_TTL: Duration = Duration::from_secs(2 * 60 * 60);
/// 卡片表上限；超出时淘汰最早的表项。
pub const MAX_CARDS: usize = 256;
/// 插件给的 resume_token 上限（字符）；超长视为非法，不建卡。
pub const MAX_RESUME_TOKEN_CHARS: usize = 512;
/// 动作名上限（字符），与 [`ACTION_PATTERN`] 一起清洗插件给的 action。
pub const MAX_ACTION_CHARS: usize = 64;
/// 动作名必须是已注册的 pc 方法名形状；不匹配时卡片与系统消息用通用文案。
pub const ACTION_PATTERN: &str = r"^pc\.[a-z_]+$";
/// 轮次参与表的上限与寿命：主流从不结束（如子代理用了别的 stream_id）时防止表无限增长。
pub const MAX_TRACKED_TURNS: usize = 256;
pub const MAX_WORKERS_PER_TURN: usize = 32;
pub const TRACKED_TURN_TTL: Duration = Duration::from_secs(6 * 60 * 60);

/// `control` 对象里宿主认的键（其余键一律丢弃）。
pub const CONTROL_FIELD: &str = "control";
pub const STATE_FIELD: &str = "state";
pub const STEP_FIELD: &str = "step";
pub const ACTION_FIELD: &str = "action";
pub const RESUME_TOKEN_FIELD: &str = "resume_token";
pub const CARD_ID_FIELD: &str = "card_id";
pub const OK_FIELD: &str = "ok";
pub const STATE_PAUSED: &str = "paused";

/// 一张卡片表 + 一张轮次参与表；由 [`crate::plugin_worker::HostWorkerBroker`] 持有，
/// AppState 与 SecurityState 经同一个 broker 共享。
#[derive(Default)]
pub struct PluginControlState {
    pub turns: turns::PluginTurnRegistry,
    pub cards: cards::ControlCardTable,
    pub agent_events: agent_event_throttle::AgentEventThrottle,
}

impl PluginControlState {
    /// 账号会话清理时随 Worker 进程一起清空（token 已随进程失效）。
    pub fn clear(&self) {
        self.turns.clear();
        self.cards.clear();
        self.agent_events.clear();
    }
}

#[cfg(test)]
mod tests;
