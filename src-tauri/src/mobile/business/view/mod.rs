//! 手机随行业务帧的投影：把对话、待处理项、项目算成发给手机的帧（docs/手机随行配对方案.md §6）。
//!
//! 规则逐条移植自前端 `src/features/mobile-companion/`，每条的出处写在实现处；GUI 宿主与纯终端
//! `stabledge-host` 共用，只依赖 serde / serde_json / regex 与终端客户端的 i18n（文案见 texts.rs，
//! 按 [`BridgeInput::locale`] 选语言）。呈现提示（[`SegmentHints`]）有就用，没有就现算。帧的发送、定时器与入站处理在调用方：
//! 调用方在 TS 会 `scheduleFlush` 的时机调 [`project`]，在 200ms 增量 tick 调 [`append_tick`]，
//! [`take_reschedule`] 为真时稍后再调一次 [`project`]，[`next_deadline`] 到点时也调一次。

mod append;
pub(crate) mod approval;
mod approval_ability;
mod approval_kit;
mod approval_knowledge;
mod approval_parts;
mod approval_payload;
mod bridge;
mod budget;
pub(crate) mod chart;
mod chart_guards;
mod chart_spec;
mod decisions;
pub(crate) mod message_parts;
mod message_window;
mod messages;
mod needs;
pub(crate) mod notices;
mod phase;
mod phone_text;
mod process_items;
pub(crate) mod provider;
pub(crate) mod question_history;
mod render_turns;
mod resumable;
mod snapshot;
pub(crate) mod status_text;
mod texts;
mod thinking;
mod tool_cards;
mod tool_input;
pub(crate) mod tool_kinds;
pub(crate) mod tool_label;
pub(crate) mod tool_title;
pub(crate) mod turn_window;
pub(crate) mod types;
pub(crate) mod visible_text;
mod wake;
// 只服务于图形版窗口的投影，纯终端由 headless 投影负责。
#[cfg(feature = "gui")]
pub(crate) mod window_state;

use serde_json::{Map, Value};

use budget::{js_int, str_of};

// 只导出宿主用得上的；夹具测试（tests/mobile_fixtures）要的纯函数走下面 `pub(crate) mod` 的真实路径。
pub use bridge::BridgeState;
pub use texts::Texts;
pub use thinking::thinking_text;
pub use types::{
    BridgeInput, CardTimeouts, ErrorNotice, Frame, HarnessInput, Outgoing, ProjectInput,
    QueueInput, SafetyInput, SegmentHints, SettingInput, ThreadInput, ThreadMeta,
};

/// 一段聊天记录：落盘 JSON（前端 `ChatSegment`，camelCase）里投影用到的字段。
#[derive(Debug, Clone, Default)]
pub struct Segment {
    pub id: String,
    pub turn_id: String,
    pub seq_no: i64,
    pub created_at: i64,
    pub role: String,
    pub seg_type: String,
    pub content: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<String>,
    pub metadata: Map<String, Value>,
}

impl Segment {
    pub fn from_value(raw: &Value) -> Self {
        let text = |key: &str| str_of(raw.get(key)).to_owned();
        let optional = |key: &str| raw.get(key).and_then(Value::as_str).map(str::to_owned);
        let int = |key: &str| raw.get(key).and_then(js_int).unwrap_or(0);
        Self {
            id: text("id"),
            turn_id: text("turnId"),
            seq_no: int("seqNo"),
            created_at: int("createdAt"),
            role: text("role"),
            seg_type: text("segType"),
            content: text("content"),
            tool_name: optional("toolName"),
            tool_call_id: optional("toolCallId"),
            metadata: raw
                .get("metadata")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default(),
        }
    }

    /// `segment.metadata?.[key]`。
    pub fn meta(&self, key: &str) -> Option<&Value> {
        self.metadata.get(key)
    }
}

/// 一条对话的输入与解析好的段，以及现算呈现提示要用的宿主语言与项目根。
#[derive(Debug)]
pub struct Thread<'a> {
    pub input: &'a ThreadInput,
    pub segments: Vec<Segment>,
    pub texts: Texts,
    pub workspace_root: Option<&'a str>,
}

impl<'a> Thread<'a> {
    /// 缺省语言（zh-CN）、无项目根。
    pub fn new(input: &'a ThreadInput) -> Self {
        Self::with_env(input, Texts::default(), None)
    }

    pub fn with_env(input: &'a ThreadInput, texts: Texts, workspace_root: Option<&'a str>) -> Self {
        let segments = input.segments.iter().map(Segment::from_value).collect();
        Self {
            input,
            segments,
            texts,
            workspace_root,
        }
    }

    pub fn id(&self) -> &str {
        &self.input.meta.id
    }

    /// bridgeView.ts `isBusy`：在跑或正在切换模式。
    pub fn busy(&self) -> bool {
        self.input.streaming || self.input.mode_transitioning
    }

    pub fn hint(&self, segment_id: &str) -> Option<&SegmentHints> {
        self.input.hints.get(segment_id)
    }
}

fn threads_of(input: &BridgeInput) -> Vec<Thread<'_>> {
    let texts = Texts::for_locale(input.locale.as_deref().unwrap_or_default());
    let root = input.workspace_root.as_deref();
    input
        .threads
        .iter()
        .map(|thread| Thread::with_env(thread, texts, root))
        .collect()
}

/// 给 `device` 的全量快照（mobileBridge.ts `snapshotBody` + `resetBaseline`）。TS 的 `sendSnapshot`
/// 先 flush 再发快照：调用方应先调 [`project`] 把积压的增量推出去（新上线设备由 [`project`] 自己处理）。
pub fn snapshot(state: &mut BridgeState, input: &BridgeInput) -> Frame {
    state.snapshot(&threads_of(input), input)
}

/// 一次投影（mobileBridge.ts `refreshOnline` + `flush`）：`input.online` 里新上线的设备各得一份
/// 快照（之前先 flush 一次）；没有新设备时就是一次 flush。delta、removed、projects、need、
/// messages、append 都从这里出；`device: None` 为广播。
pub fn project(state: &mut BridgeState, input: &BridgeInput) -> Vec<Outgoing> {
    let threads = threads_of(input);
    let arrived: Vec<String> = input
        .online
        .iter()
        .filter(|device| !state.online.contains(device))
        .cloned()
        .collect();
    if state.online.is_empty() && !input.online.is_empty() {
        state.reset_baseline(&threads, input);
    }
    state.online = input.online.clone();
    if state.online.is_empty() {
        state.clear_watched();
    }
    if arrived.is_empty() {
        return state.flush(&threads, input);
    }
    let mut out = Vec::new();
    for device in arrived {
        out.extend(state.flush(&threads, input));
        let frame = state.snapshot(&threads, input);
        out.push(Outgoing {
            device: Some(device),
            frame,
        });
    }
    out
}

/// 手机打开对话（mobileBridge.ts `handleOpen` → `pushMessages(deviceId)`）：回给这台的整窗消息，
/// 并开始跟踪这条对话。对话不存在为 `None`（TS 回 NOT_FOUND）。
pub fn conversation_messages(
    state: &mut BridgeState,
    input: &BridgeInput,
    thread_id: &str,
) -> Option<Frame> {
    let threads = threads_of(input);
    let thread = threads.iter().find(|thread| thread.id() == thread_id)?;
    Some(state.messages(thread, input))
}

/// 从手机发了消息 / 编辑 / 分叉后开始跟踪对话（TS `bridge.watched.set(threadId, "")`）。
pub fn watch(state: &mut BridgeState, thread_id: &str) {
    state.set_watched(thread_id, String::new());
}

/// 200ms 增量 tick（mobileBridge.ts `scheduleAppend`）。
pub fn append_tick(state: &mut BridgeState, input: &BridgeInput) -> Vec<Outgoing> {
    state.append_tick(&threads_of(input), input)
}

/// 手机处理掉的待处理项：下一次 `need.closed` 标 `by: "phone"`（TS `resolvedByPhone`）。
pub fn mark_resolved_by_phone(state: &mut BridgeState, need_id: &str) {
    state.resolved_by_phone.insert(need_id.to_owned());
}

/// 手机「不处理」的提问：`need.closed` 标 `declined`（bridgeNeeds.ts `declinedByPhone`）。
pub fn mark_declined_by_phone(state: &mut BridgeState, need_id: &str) {
    state.declined_by_phone.insert(need_id.to_owned());
}

/// phase / tail 被限流压住了：调用方稍后再 [`project`] 一次。读取后清零。
pub fn take_reschedule(state: &mut BridgeState) -> bool {
    std::mem::take(&mut state.reschedule)
}

/// 已推出的限时卡里最早的失效时刻（Unix 毫秒）；到点再 [`project`] 一次，推 `need.closed(expired)`。
pub fn next_deadline(state: &BridgeState, now: i64) -> Option<f64> {
    phase::next_deadline(state.needs(), now)
}
