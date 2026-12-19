//! 专注的线上结构（`docs/tui/专注-桥协议草案.md`「桥协议」）。都容忍未知字段，缺的字段取默认值。

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

/// 宿主没给 `max_terminals` 时的上限（与 sidecar `FOCUS_TERMINALS_MAX` 一致）。
pub const DEFAULT_MAX_TERMINALS: usize = 16;
/// 宿主没给 `max_targets` 时屏幕 + 窗口的上限（草案示例值）。
pub const DEFAULT_MAX_TARGETS: usize = 8;
/// 工作要求最多几个字（草案 `focus.start.requirement`）。
pub const REQUIREMENT_MAX: usize = 8000;

pub const KIND_TERMINAL: &str = "terminal";
pub const KIND_DISPLAY: &str = "display";
pub const KIND_WINDOW: &str = "window";
/// 目标 `key` 的前缀：显示器 `display:<index>`、窗口 `window:<hwnd>`、终端 `terminal:<shell_id>`。
pub const KEY_DISPLAY: &str = "display:";
pub const KEY_TERMINAL: &str = "terminal:";
pub const STATE_LOST: &str = "lost";
pub const LOST_FRAME: &str = "frame_lost";
pub const LOST_APP: &str = "app_lost";
pub const LOST_TERMINAL: &str = "terminal_closed";
pub const LOST_CAPTURE: &str = "capture_failed";
/// 视觉能力不可用的原因。
pub const REASON_NO_DISPLAY: &str = "no_display";
pub const REASON_CAPTURE_FAILED: &str = "capture_failed";
pub const REASON_WEBVIEW_UNAVAILABLE: &str = "webview_unavailable";
/// 只能经系统弹框选屏幕和窗口（Linux Wayland 会话），宿主的选择小窗列不出来。
pub const REASON_SYSTEM_DIALOG_ONLY: &str = "system_dialog_only";
/// 客户端自己补的原因（宿主不发）：宿主的能力清单里没有屏幕 / 窗口（见 `host_info`）。
pub const REASON_HOST_UNSUPPORTED: &str = "host_unsupported";
pub const PICK_OK: &str = "ok";
/// 小窗超时时取消应答里的 `reason`（宿主 `tui_bridge/focus/pick.rs`）。
pub const PICK_REASON_TIMEOUT: &str = "timeout";
/// 小窗多久没选完就关（与宿主 `focus::pick_window::PICK_TIMEOUT_MINUTES` 一致，只用于提示）。
pub const PICK_TIMEOUT_MINUTES: u64 = 10;
/// 终端状态：宿主只列 running 的，客户端再兜一次。
pub const TERMINAL_RUNNING: &str = "running";
pub const OWNER_AGENT: &str = "agent";

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Availability {
    pub available: bool,
    pub reason: Option<String>,
}

/// `hello.focus` / `focus.capabilities`。
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct FocusCaps {
    pub terminals: bool,
    pub screens: Availability,
    pub windows: Availability,
    pub picker_window: bool,
    pub visual: bool,
    pub max_terminals: usize,
    pub max_targets: usize,
    pub reason: Option<String>,
}

impl FocusCaps {
    /// 缺失或不是对象（老宿主）视为不支持，返回 `None`。
    pub fn parse(v: &Value) -> Option<Self> {
        if !v.is_object() {
            return None;
        }
        let mut caps: Self = serde_json::from_value(v.clone()).ok()?;
        if caps.max_terminals == 0 {
            caps.max_terminals = DEFAULT_MAX_TERMINALS;
        }
        if caps.max_targets == 0 {
            caps.max_targets = DEFAULT_MAX_TARGETS;
        }
        Some(caps)
    }

    pub fn supported(&self) -> bool {
        self.terminals || self.visual
    }

    /// 截不到屏幕 / 窗口的原因：顶层 > 屏幕 > 窗口；都没写而小窗建不出时算 webview。
    pub fn visual_reason(&self) -> Option<&str> {
        if self.visual {
            return None;
        }
        [&self.reason, &self.screens.reason, &self.windows.reason]
            .into_iter()
            .flatten()
            .map(String::as_str)
            .find(|r| !r.is_empty())
            .or((!self.picker_window).then_some(REASON_WEBVIEW_UNAVAILABLE))
    }
}

/// `focus.terminals.list` 的一项。
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct TerminalItem {
    pub shell_id: String,
    pub label: String,
    pub kind: String,
    pub shell: String,
    pub owner: String,
    pub cwd: String,
    pub command: String,
    pub status: String,
}

pub fn parse_terminals(v: &Value) -> Vec<TerminalItem> {
    let rows = v.as_array().map(Vec::as_slice).unwrap_or_default();
    rows.iter()
        .filter_map(|row| serde_json::from_value::<TerminalItem>(row.clone()).ok())
        .filter(|t| !t.shell_id.is_empty())
        .filter(|t| t.status.is_empty() || t.status == TERMINAL_RUNNING)
        .collect()
}

/// 小窗里选中的屏幕 / 窗口（宿主 `pick_window::PickedTarget`）。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PickedTarget {
    pub key: String,
    pub target: Value,
    pub label: String,
    pub minimized: bool,
}

impl PickedTarget {
    pub fn kind(&self) -> &'static str {
        let tagged = self.target.get("kind").and_then(Value::as_str);
        if self.key.starts_with(KEY_DISPLAY) || tagged == Some(KIND_DISPLAY) {
            KIND_DISPLAY
        } else {
            KIND_WINDOW
        }
    }
}

/// `focus.pick` 的结果；`status` 不是 ok 一律当取消（`reason:"timeout"` 单列出来提示）。
#[derive(Clone, Debug, PartialEq)]
pub enum PickOutcome {
    Picked {
        targets: Vec<PickedTarget>,
        regions: Map<String, Value>,
    },
    Cancelled,
    TimedOut,
}

impl PickOutcome {
    pub fn parse(v: &Value) -> Self {
        if v.get("status").and_then(Value::as_str) != Some(PICK_OK) {
            return match v.get("reason").and_then(Value::as_str) {
                Some(PICK_REASON_TIMEOUT) => Self::TimedOut,
                _ => Self::Cancelled,
            };
        }
        let targets = v
            .get("targets")
            .and_then(|t| serde_json::from_value::<Vec<PickedTarget>>(t.clone()).ok())
            .unwrap_or_default();
        let regions = v
            .get("regions")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        Self::Picked { targets, regions }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Watch {
    pub watch_id: String,
    pub key: String,
    pub kind: String,
    pub label: String,
    pub state: String,
    pub lost: Option<String>,
    pub regions_set: bool,
    /// 草案外的可选字段：宿主带上时 `/focus edit` 拿它当 `initial`，没带就用本地记的。
    pub target: Option<Value>,
    pub regions: Option<Value>,
}

impl Watch {
    pub fn is_lost(&self) -> bool {
        self.state == STATE_LOST || self.lost.is_some()
    }

    pub fn is_visual(&self) -> bool {
        self.kind == KIND_DISPLAY || self.kind == KIND_WINDOW
    }
}

/// 专注状态（`focus.start/add/remove/update/status` 的结果、`focus_status` 推送）。
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct FocusStatus {
    pub thread_id: String,
    pub active: bool,
    pub started_at_ms: i64,
    /// 宿主没有时发空串；万一来的是 `null` 也当空串。
    #[serde(deserialize_with = "null_as_empty")]
    pub requirement: String,
    pub watches: Vec<Watch>,
    pub turns_this_hour: u32,
    pub rate_limited_until_ms: Option<i64>,
}

fn null_as_empty<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_default())
}

impl FocusStatus {
    pub fn parse(v: &Value) -> Option<Self> {
        serde_json::from_value(v.clone()).ok()
    }

    pub fn rate_limited(&self, now_ms: i64) -> bool {
        self.rate_limited_until_ms
            .is_some_and(|until| until > now_ms)
    }
}

/// `focus_turn_started`：`images` 可能是张数也可能是数组，都折成张数。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TurnStarted {
    pub thread_id: String,
    /// 这一轮的流 id（宿主带 `stream_id` 用它，没带用 `turn_id`），中止时用。
    pub stream_id: String,
    pub images: usize,
    pub terminals: usize,
}

fn count(v: Option<&Value>) -> usize {
    match v {
        Some(Value::Array(items)) => items.len(),
        Some(n) => n.as_u64().map_or(0, |n| n as usize),
        None => 0,
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

impl TurnStarted {
    pub fn parse(v: &Value) -> Self {
        let stream_id = match text(v, "stream_id") {
            s if s.is_empty() => text(v, "turn_id"),
            s => s,
        };
        Self {
            thread_id: text(v, "thread_id"),
            stream_id,
            images: count(v.get("images")),
            terminals: count(v.get("terminals")),
        }
    }
}

/// `focus_stopped {thread_id, reason}`。
pub fn stopped(v: &Value) -> (String, String) {
    (text(v, "thread_id"), text(v, "reason"))
}
