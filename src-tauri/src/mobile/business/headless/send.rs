//! 手机发起的一轮（mobileBridge.ts `handleSend`、bridgeSend.ts、bridgeQueue.ts）：`message.send`、
//! `turn.stop`、`queue.insert / edit / remove`，以及推送循环里自动发出的队首。
//!
//! 一轮都经 `host_api::start_turn` 发出（与终端 `turn.send` 同一条路），帧由宿主总线广播，
//! [`super::live`] 自己收；这里的 [`HeadlessSink`] 只在一轮结束时叫推送循环马上跑一拍。
use std::sync::Arc;

use serde_json::{json, Map, Value};
use tokio::sync::MutexGuard;

use super::ack::{self, code, fail, Ack, Fail};
use super::attach::{self, remember_sizes};
use super::compose::{self, Parsed, MAX_SEND_CHARS};
use super::queue::Item;
use super::setting::{self, SendSetting};
use super::{capability, inputs, Core};
use crate::tui_bridge::host_api::{self, RefusalKind, TurnInput, TurnSink};

struct HeadlessSink;

impl TurnSink for HeadlessSink {
    fn frame(&self, _frame: Value) {}

    fn ended(&self, _end: Value) {
        super::kick();
    }
}

/// 发出一轮；返回时用户消息已落库。宿主拒绝按 [`Fail::from`] 换成回执。
pub(super) async fn start(turn: TurnInput) -> Result<(), Fail> {
    host_api::start_turn(turn, Arc::new(HeadlessSink))
        .await
        .map_err(|refusal| {
            tracing::info!(code = %refusal.code, "mobile turn refused by host");
            Fail::from(refusal)
        })
}

fn sent_ack(thread_id: &str, quotes: usize, more: Value) -> Value {
    let mut body = Map::new();
    body.insert("conversation_id".into(), Value::from(thread_id));
    if let Value::Object(more) = more {
        body.extend(more);
    }
    if quotes > 0 {
        body.insert("quotes".into(), Value::from(quotes));
    }
    Value::Object(body)
}

/// `message.send`。
pub(super) async fn message(body: &Value) -> Ack {
    let mut core = super::core().await;
    let rows = core.caches.threads().await;
    let title_of = |id: &str| {
        rows.iter()
            .find(|row| row.id == id)
            .map(|row| row.title.clone())
    };
    let parsed = compose::parse_send(body, title_of)?;
    if let Some(repeated) = core.sent_thread(&parsed.client_id) {
        return Ok(json!({ "conversation_id": repeated }));
    }
    let given = ack::str_of(body, "conversation_id").to_owned();
    if !given.is_empty() && inputs::thread(&mut core, &given).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    let target = Some(given.as_str()).filter(|id| !id.is_empty());
    let setting = setting::parse(&mut core, body, target).await?;
    if target.is_some() && inputs::busy(&given).await {
        return queue_while_busy(core, &given, body, &parsed, setting).await;
    }
    let thread_id = match target {
        Some(id) => id.to_owned(),
        None => create(&mut core, body).await?,
    };
    core.remember_sent(&parsed.client_id, &thread_id);
    let plugins = core.plugins.get(&thread_id).cloned().unwrap_or_default();
    drop(core);
    let sent = async {
        setting::apply(&thread_id, &setting).await?;
        let mut built = attach::build(&thread_id, body, &parsed).await?;
        built.turn.mode = setting.tui_mode();
        built.turn.plugins = plugins;
        start(built.turn).await?;
        Ok::<_, Fail>(built.sizes)
    }
    .await;
    let mut core = super::core().await;
    core.caches.invalidate(Some(&thread_id));
    core.dirty = true;
    super::kick();
    match sent {
        Ok(sizes) => {
            remember_sizes(&mut core, sizes);
            core.queue.resume(&thread_id);
            core.watch(&thread_id);
            Ok(sent_ack(&thread_id, parsed.quotes, json!({})))
        }
        Err(fail) => {
            core.forget_sent(&parsed.client_id);
            Err(fail)
        }
    }
}

/// 新对话：项目要在，建好后先落手机带来的插件开关（第一条消息就按它走）。
async fn create(core: &mut Core, body: &Value) -> Result<String, Fail> {
    let target = body.get("target").unwrap_or(&Value::Null);
    let project = Some(ack::str_of(target, "project_id")).filter(|id| !id.is_empty());
    if let Some(project) = project {
        if !core.caches.projects().await.iter().any(|p| p.id == project) {
            return Err(Fail::new(code::NOT_FOUND, "project not found"));
        }
    }
    let thread_id = host_api::create_thread(project).await.map_err(Fail::from)?;
    capability::apply_plugin_switches(core, &thread_id, body.get("plugins")).await;
    core.caches.invalidate(Some(&thread_id));
    Ok(thread_id)
}

/// bridgeQueue.ts `queueWhileBusy`：回答中发来的排进预发送队列；中途换模式要等这一轮结束。
async fn queue_while_busy(
    mut core: MutexGuard<'static, Core>,
    thread_id: &str,
    body: &Value,
    parsed: &Parsed,
    setting: SendSetting,
) -> Ack {
    let current = setting::current_mode(thread_id).await;
    if setting.mode.as_deref().is_some_and(|mode| mode != current) {
        return fail(code::BUSY, "switch mode after this turn ends");
    }
    core.remember_sent(&parsed.client_id, thread_id);
    let plugins = core.plugins.get(thread_id).cloned().unwrap_or_default();
    drop(core);
    let model_only = SendSetting {
        mode: None,
        ..setting
    };
    let built = match setting::apply(thread_id, &model_only).await {
        Ok(()) => attach::build(thread_id, body, parsed).await,
        Err(fail) => Err(fail),
    };
    let mut core = super::core().await;
    let mut built = match built {
        Ok(built) => built,
        Err(fail) => {
            core.forget_sent(&parsed.client_id);
            return Err(fail);
        }
    };
    built.turn.plugins = plugins;
    remember_sizes(&mut core, built.sizes);
    core.queue.enqueue(built.turn);
    core.watch(thread_id);
    super::kick();
    Ok(sent_ack(
        thread_id,
        parsed.quotes,
        json!({ "queued": true }),
    ))
}

async fn abort_all(thread_id: &str) -> bool {
    let streams = inputs::streams_of(thread_id).await;
    for stream_id in &streams {
        host_api::abort_stream(stream_id).await;
    }
    !streams.is_empty()
}

/// `turn.stop`：与终端停止同一条路；停止会让预发送队列停住。
pub(super) async fn stop(body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let mut core = super::core().await;
    if inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    let stopped = abort_all(thread_id).await;
    if stopped {
        core.queue.pause(thread_id);
    }
    core.dirty = true;
    super::kick();
    Ok(json!({ "stopped": stopped }))
}

/// `queue.insert / edit / remove`（bridgeQueue.ts `handleQueue`）。
/// 预发送队列里没有这一条：线上 `not_found`，日志里记内部码。
fn queue_missing() -> Fail {
    Fail::new(code::NOT_FOUND, "queued message not found").internal(ack::internal::QUEUE_NOT_FOUND)
}

pub(super) async fn queue(kind: &str, body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let id = ack::str_of(body, "id");
    if thread_id.is_empty() || id.is_empty() {
        return fail(code::BAD_REQUEST, "");
    }
    let mut core = super::core().await;
    if inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    if !core.queue.contains(thread_id, id) {
        return Err(queue_missing());
    }
    let busy = kind == "queue.insert" && inputs::busy(thread_id).await;
    match kind {
        "queue.edit" => {
            let text = body
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if text.is_empty() || compose::utf16_len(text) > MAX_SEND_CHARS {
                return fail(code::BAD_REQUEST, "");
            }
            core.queue.edit(thread_id, id, text);
        }
        "queue.remove" => {
            core.queue.remove(thread_id, id);
        }
        "queue.insert" if busy => {
            core.queue.force(thread_id, id);
            abort_all(thread_id).await;
        }
        "queue.insert" => {
            let Some(item) = core.queue.take(thread_id, Some(id)) else {
                return Err(queue_missing());
            };
            drop(core);
            let sent = start(item.turn.clone()).await;
            core = super::core().await;
            if sent.is_err() {
                core.queue.restore(item);
                return fail(code::REJECTED, "desktop did not accept the message");
            }
            core.watch(thread_id);
        }
        _ => return fail(code::BAD_REQUEST, "unsupported"),
    }
    core.dirty = true;
    super::kick();
    Ok(json!({ "conversation_id": thread_id, "queued": core.queue.view(thread_id) }))
}

/// 推送循环里到点的队首（bridgeQueue.ts `sendQueued`）：对话又被占着就放回，其余失败丢掉。
pub(super) async fn send_queued(items: Vec<Item>) {
    for item in items {
        let thread_id = item.turn.thread_id.clone();
        let result = host_api::start_turn(item.turn.clone(), Arc::new(HeadlessSink)).await;
        let mut core = super::core().await;
        match result {
            Ok(()) => core.watch(&thread_id),
            Err(refusal) if refusal.kind == RefusalKind::Busy => core.queue.restore(item),
            Err(refusal) => {
                tracing::warn!(code = %refusal.code, "mobile queued message was not sent");
                core.dirty = true;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sent_ack_carries_quotes_only_when_present() {
        assert_eq!(
            sent_ack("t1", 0, json!({})),
            json!({ "conversation_id": "t1" })
        );
        assert_eq!(
            sent_ack("t1", 2, json!({ "queued": true })),
            json!({ "conversation_id": "t1", "queued": true, "quotes": 2 })
        );
    }
}
