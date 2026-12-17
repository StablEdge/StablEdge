//! 对话明细分批加载（配对方案 §6.26，数据结构稿与桌面确认在 `.scratch-review/phone-1209/`）：
//! `conversation.outline` 取目录、`conversation.turns` 取正文。两种模式都在登记点由宿主截下（同
//! `todo_create.rs`），历史轮次由宿主直接读库，WebView 不搬全量历史。
//!
//! - 一轮 = 一个用户段到下一个用户段之前；游标是用户段的 `seq`，结果不含游标本身；
//! - 正文一批按「单帧上限 64 KiB − 摘要 − 帧头余量」装，放不下就少给，至少 1 轮，单轮超了裁并标
//!   `truncated`；仍超限的回执由 `SERVICE.push` 改回 `frame_too_large`，不静默丢；
//! - 回执带宿主的单调 `cursor`（`frame_cursor`），`conversation.turns` 另带这条对话此刻的摘要（不带
//!   `activity`，手机从 `conversation.delta` 拿）；
//! - 对话正在跑时最后一轮标 `running`，之后以 `conversation.turn` 为准。
use std::collections::HashMap;

use serde_json::{json, Value};

use super::super::events::MobileInboundPayload;
use super::super::frame_cursor;
use super::super::protocol::{types, FEATURES, MAX_OUTBOUND_FRAME_BYTES};
use super::headless::ack::{self, code, Ack, Fail};
use super::turn_pages_args::{outline_page, turn_pick, OutlineArgs, Pick, TurnsArgs};
use super::view::turn_window::{outline_item, turn_value, OutlineSource, TurnHead};
use super::view::{Texts, ThreadInput};
use crate::commands::storage::turn_pages_read::{load_segments, load_starts, TurnStart};
use crate::state::AppState;

const KINDS: &[&str] = &[types::CONVERSATION_OUTLINE, types::CONVERSATION_TURNS];
/// 宿主投影推 `conversation.turn` 时一轮正文的字节预算（单帧上限 64 KiB，留出帧头）。
pub(super) const TURNS_BYTE_BUDGET: usize = 44 * 1024;
/// `conversation.turns` 回执的帧头余量：回执外壳（`type`/`id`/`re`/`ok`/`cursor`/`has_more_*`）与 JSON 标点。
const FRAME_HEADROOM: usize = 2 * 1024;
/// 第一轮装不下时按超出的量收紧预算重装的次数（用户段、过程条目按估算装，实际会略超）。
const FIRST_TURN_RETRIES: usize = 3;
const SEQ_KEY: &str = "seqNo";

mod msg {
    pub const NOT_READY: &str = "desktop is not ready";
    pub const NO_CONVERSATION: &str = "conversation not found";
    pub const NO_TURN: &str = "turn not found";
    pub const READ_FAILED: &str = "desktop could not read this conversation";
}

pub(super) fn handles(kind: &str) -> bool {
    KINDS.contains(&kind)
}

pub(super) fn deliver(payload: MobileInboundPayload) {
    crate::runtime::spawn_background(async move {
        let MobileInboundPayload {
            device_id,
            frame_id,
            kind,
            body,
        } = payload;
        let ack = handle(&kind, &body).await;
        ack::reply(&device_id, &frame_id, &kind, ack);
    });
}

async fn handle(kind: &str, body: &Value) -> Ack {
    let state = crate::host::try_app_state()
        .ok_or_else(|| Fail::new(code::DESKTOP_UNAVAILABLE, msg::NOT_READY))?;
    if kind == types::CONVERSATION_OUTLINE {
        let args = OutlineArgs::parse(body, FEATURES.turn_pages_limits.outline)?;
        let starts = starts(state, &args.conversation_id).await?;
        return Ok(outline(&args, &starts));
    }
    let args = TurnsArgs::parse(body, FEATURES.turn_pages_limits.turns)?;
    let starts = starts(state, &args.conversation_id).await?;
    let pick = turn_pick(&starts, &args.pick, args.limit)
        .ok_or_else(|| Fail::new(code::NOT_FOUND, msg::NO_TURN))?;
    let running = running(state, &args.conversation_id).await;
    turns(state, &args.conversation_id, &starts, pick, running).await
}

async fn starts(state: &AppState, conversation_id: &str) -> Result<Vec<TurnStart>, Fail> {
    match load_starts(state, conversation_id).await {
        Ok(Some(starts)) => Ok(starts),
        Ok(None) => Err(Fail::new(code::NOT_FOUND, msg::NO_CONVERSATION)),
        Err(error) => {
            tracing::warn!(%error, "mobile turn pages: read outline failed");
            Err(Fail::new(code::INTERNAL, msg::READ_FAILED))
        }
    }
}

/// 这条对话此刻在流注册表里有流（在跑）。
async fn running(state: &AppState, conversation_id: &str) -> bool {
    let active = state.stream_abort.read().await.active_streams();
    active.iter().any(|view| view.thread_id == conversation_id)
}

fn source_of(start: &TurnStart) -> OutlineSource<'_> {
    OutlineSource {
        id: &start.turn_id,
        seq: start.seq,
        at: start.at,
        content: &start.content,
        source: &start.origin.source,
        peer_title: start.origin.peer_from_title.as_deref(),
        worker_name: start.origin.worker_name.as_deref(),
        worker_title: start.origin.worker_title.as_deref(),
        model_key: start.model_key.as_deref(),
    }
}

fn outline(args: &OutlineArgs, starts: &[TurnStart]) -> Value {
    let (range, has_more) = outline_page(starts, args.before_seq, args.limit);
    let sizes = HashMap::new();
    let items: Vec<Value> = starts[range]
        .iter()
        .map(|start| serde_json::to_value(outline_item(&source_of(start), &sizes)))
        .filter_map(Result::ok)
        .collect();
    json!({
        "conversation_id": args.conversation_id,
        "items": items,
        "has_more": has_more,
        "total": starts.len(),
        "cursor": frame_cursor::next(),
    })
}

/// 宿主语言与当前项目根（呈现提示要用，同宿主投影 `inputs::host_env`）。
fn env_of(state: &AppState) -> (Texts, Option<String>) {
    let texts = Texts::for_locale(crate::notify::ui_locale());
    let root = crate::storage::workspace_runtime::WorkspaceRuntime::load(&state.user_root())
        .ok()
        .and_then(|runtime| runtime.workspace_root())
        .map(|path| path.to_string_lossy().into_owned());
    (texts, root)
}

async fn turns(
    state: &AppState,
    conversation_id: &str,
    starts: &[TurnStart],
    pick: Pick,
    running: bool,
) -> Ack {
    let picked = &starts[pick.range.clone()];
    let Some(from) = picked.first().map(|start| start.seq) else {
        return Ok(json!({
            "conversation_id": conversation_id,
            "turns": [],
            "has_more_before": false,
            "has_more_after": false,
            "cursor": frame_cursor::next(),
        }));
    };
    let to = starts.get(pick.range.end).map(|start| start.seq);
    let segments = load_segments(state, conversation_id, from, to)
        .await
        .map_err(|error| {
            tracing::warn!(%error, "mobile turn pages: read turns failed");
            Fail::new(code::INTERNAL, msg::READ_FAILED)
        })?;
    let (texts, root) = env_of(state);
    let groups = split_by_turn(segments, picked);
    let last_index = starts.len().saturating_sub(1);
    let mut order: Vec<usize> = (0..picked.len()).collect();
    if !pick.oldest_first {
        order.reverse();
    }
    let conversation = reply_summary(conversation_id);
    let mut left = turns_budget(conversation.as_ref());
    let mut kept: Vec<(usize, Value)> = Vec::new();
    for index in order {
        let start = &picked[index];
        let mut input = ThreadInput::default();
        input.meta.id = conversation_id.to_owned();
        input.segments = groups[index].clone();
        input.hints = super::view::provider::segment_hints(&input, texts, root.as_deref());
        let head = TurnHead {
            id: start.turn_id.clone(),
            seq: start.seq,
            at: start.at,
            running: running && pick.range.start + index == last_index,
        };
        let retries = if kept.is_empty() {
            FIRST_TURN_RETRIES
        } else {
            0
        };
        let (value, size) = fit_turn(left, retries, |budget| {
            let env = (texts, root.as_deref());
            turn_value(&input, head.clone(), env, &HashMap::new(), budget)
        });
        if !kept.is_empty() && size > left {
            break;
        }
        left = left.saturating_sub(size);
        kept.push((index, value));
    }
    kept.sort_by_key(|(index, _)| *index);
    let first = kept.first().map_or(0, |(index, _)| *index) + pick.range.start;
    let last = kept.last().map_or(0, |(index, _)| *index) + pick.range.start;
    let mut reply = json!({
        "conversation_id": conversation_id,
        "turns": kept.into_iter().map(|(_, value)| value).collect::<Vec<_>>(),
        "has_more_before": first > 0,
        "has_more_after": last < last_index,
        "cursor": frame_cursor::next(),
    });
    if let Some(summary) = conversation {
        reply["conversation"] = summary;
    }
    Ok(reply)
}

fn json_size(value: &Value) -> usize {
    serde_json::to_vec(value).map_or(0, |bytes| bytes.len())
}

/// 回执里的对话摘要不带 `activity`：待办 / 终端 / 子代理可到几十 KB，手机从 `conversation.delta` 拿。
fn reply_summary(conversation_id: &str) -> Option<Value> {
    let mut summary = frame_cursor::summary(conversation_id)?;
    if let Some(map) = summary.as_object_mut() {
        map.remove("activity");
    }
    Some(summary)
}

/// `conversation.turns` 回执里正文的预算：单帧上限减去摘要与帧头余量。
fn turns_budget(summary: Option<&Value>) -> usize {
    MAX_OUTBOUND_FRAME_BYTES.saturating_sub(FRAME_HEADROOM + summary.map_or(0, json_size))
}

/// 按 `left` 装一轮；超了就按超出的量收紧预算重装，最多 `retries` 次。返回 (正文, 字节数)。
fn fit_turn(left: usize, retries: usize, build: impl Fn(usize) -> Value) -> (Value, usize) {
    let mut budget = left;
    let mut value = build(budget);
    let mut size = json_size(&value);
    for _ in 0..retries {
        if size <= left || budget == 0 {
            break;
        }
        budget = budget.saturating_sub(size - left);
        value = build(budget);
        size = json_size(&value);
    }
    (value, size)
}

/// 按轮起点切开读到的段：第 `i` 组是 `[picked[i].seq, picked[i + 1].seq)`。
fn split_by_turn(segments: Vec<Value>, picked: &[TurnStart]) -> Vec<Vec<Value>> {
    let mut groups: Vec<Vec<Value>> = vec![Vec::new(); picked.len()];
    for segment in segments {
        let seq = segment.get(SEQ_KEY).and_then(Value::as_i64).unwrap_or(-1);
        let index = picked
            .iter()
            .rposition(|start| start.seq <= seq)
            .unwrap_or(0);
        groups[index].push(segment);
    }
    groups
}

#[cfg(test)]
#[path = "turn_pages_tests.rs"]
mod tests;
