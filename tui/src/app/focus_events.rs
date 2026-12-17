//! 专注里异步到来的东西：`focus.pick` 的回包、宿主推送（`focus_status` /
//! `focus_turn_started` / `focus_stopped`），以及据此更新状态、追加目标。
//! 命令和浮层提交在 `app::focus`，按键在 `app::focus_keys`。

use serde_json::{json, Map, Value};

use super::{App, Overlay, Turn};
use crate::focus::text::{lost_text, stopped_text, turn_marker};
use crate::focus::{Entry, PickPurpose};
use crate::i18n::tf;
use crate::mode::Mode;
use crate::msg::RemoteError;
use crate::protocol::focus::{
    stopped, FocusStatus, PickOutcome, PickedTarget, TurnStarted, PICK_TIMEOUT_MINUTES,
};
use crate::protocol::{events, methods};
use crate::transcript::Block;

/// runner 自发的一轮按专注跑，不是 Complex：轮末不做「回落成 Lite」判定、不刷 Complex 方案。
/// 不能用 `modes.current`——在 Complex 对话上开专注时它还是 Complex，每轮都会误报回落。
const FOCUS_TURN_MODE: Mode = Mode::AgentLite;

impl App {
    /// 主循环里收到的应答：只有异步的 `focus.pick` 在这里收；其余（已放弃的）丢掉。
    pub(super) fn on_reply(&mut self, id: u64, result: Result<Value, RemoteError>) {
        if self.connect_owns(id) {
            return self.connect_reply(result);
        }
        let Some(pick) = self.focus.pick.take() else {
            return;
        };
        if pick.id != id {
            self.focus.pick = Some(pick);
            return;
        }
        if let Some(Overlay::Focus(panel)) = &mut self.overlay {
            panel.picking = false;
        }
        let outcome = match result {
            Ok(v) => PickOutcome::parse(&v),
            Err(error) => return self.focus_fail(&error),
        };
        let (targets, regions) = match outcome {
            PickOutcome::Picked { targets, regions } => (targets, regions),
            PickOutcome::Cancelled => return,
            PickOutcome::TimedOut => {
                let minutes = PICK_TIMEOUT_MINUTES.to_string();
                return self.flash(tf("tui:focus.pick.timeout", &[("minutes", &minutes)]));
            }
        };
        match pick.purpose {
            PickPurpose::Panel => {
                if let Some(Overlay::Focus(panel)) = &mut self.overlay {
                    panel.merge_pick(targets, &regions);
                }
            }
            PickPurpose::Edit { watch_id, key } => {
                self.finish_edit(&watch_id, &key, targets, &regions);
            }
        }
    }

    /// `/focus edit` 的小窗回来了：同一目标只改屏蔽裁切；换了目标就先加新的再去掉旧的。
    fn finish_edit(
        &mut self,
        watch_id: &str,
        key: &str,
        targets: Vec<PickedTarget>,
        regions: &Map<String, Value>,
    ) {
        let thread_id = self.focus_thread();
        if let Some(target) = targets.iter().find(|t| t.key == key) {
            let label = target.label.clone();
            let next = regions.get(key).cloned().unwrap_or_else(|| json!({}));
            let params = json!({ "thread_id": thread_id, "watch_id": watch_id, "regions": next });
            match self.call(methods::FOCUS_UPDATE, params) {
                Ok(v) => {
                    self.set_focus_status(&v);
                    let entry = Entry::Visual {
                        target: target.clone(),
                        regions: Some(next),
                    };
                    self.focus.remember(&[entry]);
                    self.notice(tf("tui:focus.updated", &[("name", &label)]));
                }
                Err(error) => self.focus_fail(&error),
            }
            return;
        }
        let entries: Vec<Entry> = targets
            .into_iter()
            .map(|target| {
                let regions = regions.get(&target.key).cloned();
                Entry::Visual { target, regions }
            })
            .collect();
        if entries.is_empty() || !self.focus_add_entries(&entries) {
            return;
        }
        let params = json!({ "thread_id": thread_id, "watch_ids": [watch_id] });
        match self.call(methods::FOCUS_REMOVE, params) {
            Ok(v) => self.set_focus_status(&v),
            Err(error) => self.focus_fail(&error),
        }
    }

    /// `focus.add`；成功返回 true。
    pub(super) fn focus_add_entries(&mut self, entries: &[Entry]) -> bool {
        let specs: Vec<Value> = entries.iter().map(Entry::spec).collect();
        let params = json!({ "thread_id": self.focus_thread(), "targets": specs });
        match self.call(methods::FOCUS_ADD, params) {
            Ok(v) => {
                self.focus.remember(entries);
                self.set_focus_status(&v);
                let count = self.focus.status.as_ref().map_or(0, |s| s.watches.len());
                self.notice(tf("tui:focus.added", &[("count", &count.to_string())]));
                true
            }
            Err(error) => {
                self.focus_fail(&error);
                false
            }
        }
    }

    pub(super) fn set_focus_status(&mut self, v: &Value) {
        if let Some(status) = FocusStatus::parse(v) {
            self.apply_focus_status(status);
        }
    }

    fn apply_focus_status(&mut self, status: FocusStatus) {
        for watch in self.focus.apply(status) {
            let reason = lost_text(watch.lost.as_deref());
            let params = [("name", watch.label.as_str()), ("reason", reason.as_str())];
            self.warn(tf("tui:focus.lostNotice", &params));
        }
    }

    pub(super) fn on_focus_event(&mut self, name: &str, data: &Value) {
        match name {
            events::FOCUS_STATUS => {
                if let Some(status) = FocusStatus::parse(data) {
                    if self.focus_thread_matches(&status.thread_id) {
                        self.apply_focus_status(status);
                    }
                }
            }
            events::FOCUS_TURN_STARTED => self.on_focus_turn(&TurnStarted::parse(data)),
            events::FOCUS_STOPPED => {
                let (thread_id, reason) = stopped(data);
                if self.focus_thread_matches(&thread_id) && self.focus.status.take().is_some() {
                    self.focus.esc_armed = None;
                    self.notice(stopped_text(&reason));
                }
            }
            _ => {}
        }
    }

    fn focus_thread_matches(&self, thread_id: &str) -> bool {
        thread_id.is_empty()
            || self.focus.thread_id() == Some(thread_id)
            || self.thread.as_ref().is_some_and(|t| t.id == thread_id)
    }

    /// runner 自己发起了一轮：对话流里插一条小标记，之后的 `stream` / `turn_end` 照普通轮次走。
    fn on_focus_turn(&mut self, started: &TurnStarted) {
        if !self.focus_thread_matches(&started.thread_id) {
            return;
        }
        let mark = self.theme.glyphs().auto_turn;
        let text = turn_marker(started.images, started.terminals);
        self.transcript
            .push(Block::Divider(format!("{mark} {text}")));
        if self.turn.is_none() {
            let t = &mut self.transcript;
            t.scroll = 0;
            t.unseen = false;
            t.turn_start = t.blocks.len();
            self.turn = Some(Turn::new(started.stream_id.clone(), FOCUS_TURN_MODE));
        }
    }
}
