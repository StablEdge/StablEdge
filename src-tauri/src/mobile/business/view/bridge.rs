//! 桥的进程内状态与推送顺序（mobileBridge.ts 的 `bridge` / `flush` / `pushMessages` / `pushAppend` /
//! `resetBaseline` / `snapshotBody`）。这里只算出要发的帧，发送、定时与入站处理在调用方。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{Map, Value};

use super::append::AppendState;
use super::messages::{message_window, messages_key};
use super::needs::{closed_resolution, need_frames, NeedRecord};
use super::phase::PhaseGate;
use super::snapshot::{current_view, projects_of, summary_of, View};
use super::thinking::TailState;
use super::types::{frame, BridgeInput, Frame, Outgoing};
use super::Thread;
#[path = "bridge_viewers.rs"]
mod viewers;

const CURSOR_KEY: &str = "cursor";

/// mobileBridge.ts `BridgeState` 里与投影有关的部分，外加 bridgeNeeds / bridgeTimeout / bridgePhase /
/// bridgeThinking / bridgeAppend / bridgeOrganize 各自的模块级状态。
#[derive(Debug, Default)]
pub struct BridgeState {
    cursor: u64,
    /// 在线设备，按上线顺序。
    pub(super) online: Vec<String>,
    /// 基线：对话 id → 上次推出的摘要 JSON（按推出顺序）。
    conversations: Vec<(String, String)>,
    needs: Vec<NeedRecord>,
    /// 手机打开过的对话 → 消息指纹（插入顺序，同 TS `Map`）。
    watched: Vec<(String, String)>,
    pub(super) resolved_by_phone: HashSet<String>,
    pub(super) declined_by_phone: HashSet<String>,
    /// bridgeTimeout.ts `released`。
    released: HashSet<String>,
    /// bridgeOrganize.ts `sentProjects`。
    sent_projects: String,
    phase: PhaseGate,
    tail: TailState,
    append: AppendState,
    /// phase / tail 被限流压住：调用方稍后（TS `FLUSH_MS`）再投影一次。
    pub(super) reschedule: bool,
}

fn value<T: Serialize + ?Sized>(item: &T) -> Value {
    serde_json::to_value(item).unwrap_or(Value::Null)
}

fn fields<const N: usize>(pairs: [(&str, Value); N]) -> Map<String, Value> {
    pairs
        .into_iter()
        .map(|(key, item)| (key.to_owned(), item))
        .collect()
}

fn needs_json(needs: &[NeedRecord]) -> Value {
    Value::Array(needs.iter().map(|need| need.json.clone()).collect())
}

fn find<'t, 'a>(threads: &'t [Thread<'a>], id: &str) -> Option<&'t Thread<'a>> {
    threads.iter().find(|thread| thread.id() == id)
}

impl BridgeState {
    /// 帧体：`cursor` 在最前，其余字段按给定顺序（TS `{ cursor: nextCursor(), ...body }`）。
    fn frame(&mut self, kind: &str, rest: Map<String, Value>) -> Frame {
        self.cursor += 1;
        let mut body = Map::new();
        body.insert(CURSOR_KEY.to_owned(), Value::from(self.cursor));
        body.extend(rest);
        Frame {
            kind: kind.to_owned(),
            body: Value::Object(body),
        }
    }

    fn broadcast(&mut self, kind: &str, rest: Map<String, Value>) -> Outgoing {
        let frame = self.frame(kind, rest);
        Outgoing {
            device: None,
            frame,
        }
    }

    fn view(&mut self, threads: &[Thread<'_>], input: &BridgeInput) -> View {
        current_view(threads, input, &mut self.phase, &mut self.released)
    }

    pub(super) fn set_watched(&mut self, thread_id: &str, key: String) {
        match self.watched.iter_mut().find(|(id, _)| id == thread_id) {
            Some(entry) => entry.1 = key,
            None => self.watched.push((thread_id.to_owned(), key)),
        }
    }

    /// 没有手机在线：不再跟踪任何对话（TS `bridge.watched.clear()`）。
    pub(super) fn clear_watched(&mut self) {
        self.watched.clear();
    }

    fn watched_key(thread: &Thread<'_>, input: &BridgeInput) -> String {
        messages_key(&message_window(thread, &input.attachment_sizes).0)
    }

    /// mobileBridge.ts `resetBaseline`：以当前视图为基线。
    pub(super) fn reset_baseline(&mut self, threads: &[Thread<'_>], input: &BridgeInput) {
        let view = self.view(threads, input);
        self.conversations = view
            .conversations
            .iter()
            .map(|item| {
                (
                    item.id.clone(),
                    serde_json::to_string(item).unwrap_or_default(),
                )
            })
            .collect();
        self.needs = view.needs;
    }

    /// mobileBridge.ts `snapshotBody` + `resetBaseline`。
    pub(super) fn snapshot(&mut self, threads: &[Thread<'_>], input: &BridgeInput) -> Frame {
        let view = self.view(threads, input);
        let projects = projects_of(input);
        self.sent_projects = serde_json::to_string(&projects).unwrap_or_default();
        let mut rest = fields([
            ("projects", value(&projects)),
            ("conversations", value(&view.conversations)),
            ("needs", needs_json(&view.needs)),
        ]);
        if view.needs_dropped > 0 {
            rest.insert("needs_dropped".to_owned(), Value::from(view.needs_dropped));
        }
        let snapshot = self.frame(frame::SNAPSHOT, rest);
        self.reset_baseline(threads, input);
        snapshot
    }

    /// mobileBridge.ts `pushMessages`：整窗 `conversation.messages`，并记下窗口末条与指纹。
    pub(super) fn messages(&mut self, thread: &Thread<'_>, input: &BridgeInput) -> Frame {
        let (messages, more) = message_window(thread, &input.attachment_sizes);
        let rest = fields([
            ("conversation_id", Value::from(thread.id())),
            (
                "conversation",
                value(&summary_of(thread, input, &mut self.phase)),
            ),
            ("messages", value(&messages)),
            ("more_on_desktop", Value::Bool(more)),
        ]);
        let frame = self.frame(frame::MESSAGES, rest);
        self.append.remember_window(thread.id(), &messages);
        self.set_watched(thread.id(), messages_key(&messages));
        frame
    }

    /// mobileBridge.ts `pushAppend`：只是最后一条回复变长时发 `conversation.append`（广播）。
    pub(super) fn push_append(
        &mut self,
        thread: &Thread<'_>,
        input: &BridgeInput,
    ) -> Option<Outgoing> {
        // bridgeThinking.ts `isViewed`（`viewing` 已按在线设备裁过，`pruneViewing`）。
        let viewed = input
            .viewing
            .iter()
            .any(|(device, id)| id == thread.id() && self.online.contains(device));
        let Some(Value::Object(body)) = self.append.append_for(thread, viewed) else {
            return None;
        };
        let mut rest = fields([("conversation_id", Value::from(thread.id()))]);
        rest.extend(body);
        let out = self.broadcast(frame::APPEND, rest);
        self.set_watched(thread.id(), Self::watched_key(thread, input));
        Some(out)
    }

    /// mobileBridge.ts `scheduleAppend` 的 tick：在跑、被看着、指纹变了的对话先发增量。
    pub(super) fn append_tick(
        &mut self,
        threads: &[Thread<'_>],
        input: &BridgeInput,
    ) -> Vec<Outgoing> {
        if self.online.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for (thread_id, key) in self.watched.clone() {
            let Some(thread) = find(threads, &thread_id) else {
                continue;
            };
            if thread.busy() && Self::watched_key(thread, input) != key {
                out.extend(self.push_append(thread, input));
            }
        }
        out
    }

    /// mobileBridge.ts `flush`：把自上次以来的变化推出去。
    pub(super) fn flush(&mut self, threads: &[Thread<'_>], input: &BridgeInput) -> Vec<Outgoing> {
        if self.online.is_empty() {
            return Vec::new();
        }
        let view = self.view(threads, input);
        let mut out = Vec::new();
        let mut next = Vec::with_capacity(view.conversations.len());
        for conversation in &view.conversations {
            let json = serde_json::to_string(conversation).unwrap_or_default();
            let before = self
                .conversations
                .iter()
                .find(|(id, _)| *id == conversation.id);
            let changed = before.map(|(_, sent)| sent) != Some(&json);
            let segments = find(threads, &conversation.id).map_or(&[][..], |t| &t.segments[..]);
            let targets = self.tail.delta_targets(
                conversation,
                changed,
                &self.online,
                &input.viewing,
                segments,
                input.now,
            );
            for (device, target) in targets {
                let frame = self.frame(frame::DELTA, fields([("conversation", value(&target))]));
                out.push(Outgoing { device, frame });
            }
            next.push((conversation.id.clone(), json));
        }
        let removed: Vec<String> = self
            .conversations
            .iter()
            .filter(|(id, _)| find(threads, id).is_none())
            .map(|(id, _)| id.clone())
            .collect();
        for id in removed {
            out.push(self.broadcast(
                frame::REMOVED,
                fields([("conversation_id", Value::from(id))]),
            ));
        }
        self.conversations = next;
        if self.phase.take_held() || self.tail.take_held() {
            self.reschedule = true;
        }
        // bridgeOrganize.ts `changedProjects`。
        let projects = projects_of(input);
        let projects_json = serde_json::to_string(&projects).unwrap_or_default();
        if projects_json != self.sent_projects {
            self.sent_projects = projects_json;
            out.push(self.broadcast(
                frame::PROJECTS_CHANGED,
                fields([("projects", value(&projects))]),
            ));
        }
        self.flush_needs(threads, input, view.needs, &mut out);
        self.flush_watched(threads, input, &mut out);
        out
    }

    fn flush_needs(
        &mut self,
        threads: &[Thread<'_>],
        input: &BridgeInput,
        next: Vec<NeedRecord>,
        out: &mut Vec<Outgoing>,
    ) {
        let previous = std::mem::take(&mut self.needs);
        let resolved = &mut self.resolved_by_phone;
        let declined = &mut self.declined_by_phone;
        let frames = need_frames(&previous, &next, |need| {
            let by_phone = resolved.remove(&need.id);
            closed_resolution(
                need,
                by_phone,
                threads,
                declined,
                &input.answered_decisions,
                input.now,
            )
        });
        for (kind, rest) in frames {
            out.push(self.broadcast(kind, rest));
        }
        self.needs = next;
    }

    /// 手机打开着的对话：刚停下补推整窗对账；否则只是最后一条变长就发增量，其余变化推整窗。
    /// 整窗只发给正打开着这条对话的在线设备（bridgeDetail.ts `pushDetail`，§6.26），没人看只记指纹；
    /// 分页打开的设备由调用方换成 `conversation.turn`（纯终端见 `headless/paged.rs`）。
    fn flush_watched(
        &mut self,
        threads: &[Thread<'_>],
        input: &BridgeInput,
        out: &mut Vec<Outgoing>,
    ) {
        for (thread_id, key) in self.watched.clone() {
            let Some(thread) = find(threads, &thread_id) else {
                self.watched.retain(|(id, _)| *id != thread_id);
                continue;
            };
            let ended = self.append.run_ended(&thread_id, thread.busy());
            if !ended && Self::watched_key(thread, input) == key {
                continue;
            }
            if !ended {
                if let Some(append) = self.push_append(thread, input) {
                    out.push(append);
                    continue;
                }
            }
            out.extend(self.messages_to_viewers(thread, input));
        }
    }

    pub(super) fn needs(&self) -> &[NeedRecord] {
        &self.needs
    }
}
