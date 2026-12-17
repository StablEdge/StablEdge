//! 一轮对话：发出、流式帧、审批 / 提问入队、结束、中止，以及运行中的本地排队。

use serde_json::{json, Value};

use super::{App, ThreadRef, Turn};
use crate::i18n::t;
use crate::mode::{fell_back_to_lite, Mode, FRAME_HARNESS_PLAN};
use crate::protocol::{codes, doc, events, frames, methods};
use crate::transcript::{change_of, Block};
use crate::turn_extras::TurnSendExtras;
use crate::update::{UpdateNotice, REQUIRED_TITLE};

/// 新对话在本地先用第一句话的前多少字作标题（宿主落库时同样这么取）。
const LOCAL_TITLE_CHARS: usize = 30;
const ELLIPSIS: char = '…';

/// 本地标题：第一个非空行的前 `LOCAL_TITLE_CHARS` 字，被截断时末尾加 `…`（只影响终端显示，
/// 宿主落库的标题不变）。
fn local_title(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or_default();
    let mut title: String = line.chars().take(LOCAL_TITLE_CHARS).collect();
    if line.chars().count() > LOCAL_TITLE_CHARS {
        title.push(ELLIPSIS);
    }
    title
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// `15:03` 这样的本地时刻。
fn clock() -> String {
    chrono::Local::now().format("%H:%M").to_string()
}

impl App {
    pub(crate) fn on_event(&mut self, name: &str, data: Value) {
        match name {
            events::STREAM => self.on_frame(&data),
            events::TURN_END => self.on_turn_end(&data),
            events::UPDATE_POLICY => self.on_update_policy(&data),
            _ if super::ui_prefs::is_pref_push(name) => self.on_pref_push(name, &data),
            events::FOCUS_STATUS | events::FOCUS_TURN_STARTED | events::FOCUS_STOPPED => {
                self.on_focus_event(name, &data);
            }
            events::MOBILE_STATUS => self.set_mobile(&data),
            events::MOBILE_PAIR_REQUEST => self.on_pair_request(&data),
            events::MOBILE_PAIR_RESOLVED => self.on_pair_resolved(&data),
            events::MOBILE_SAFETY_KEY_REQUEST => self.on_safety_key_request(&data),
            events::MOBILE_SAFETY_KEY_RESOLVED => self.on_safety_key_resolved(&data),
            events::THREADS_CHANGED => self.on_threads_changed(&data),
            events::HOST_CAPABILITIES_CHANGED => {
                crate::protocol::host_info::publish_runtime_caps(&data)
            }
            #[cfg(not(feature = "me"))]
            events::AUTH_CHANGED => {
                self.on_auth_changed(&data);
            }
            crate::protocol::manage::events::MANAGE_CHANGED => self.on_manage_changed(),
            doc::events::MEDIA_TRANSCRIBE_PROGRESS => self.on_transcribe_progress(&data),
            crate::protocol::git::events::REPO_CHANGED
            | crate::protocol::git::events::BRANCHES_CHANGED => self.on_git_event(name, &data),
            _ if crate::issues_panel::is_push(name) => self.on_issues_push(name, &data),
            _ if crate::os_notify::is_push(name) => self.on_os_notify(name, &data),
            #[cfg(not(feature = "me"))]
            crate::inbox::wire::events::COLLAB_INBOX_CHANGED => self.on_inbox_changed(),
            #[cfg(not(feature = "me"))]
            crate::notices::wire::events::CHANGED => self.on_notices_changed(&data),
            #[cfg(not(feature = "me"))]
            crate::protocol::team::events::TEAM_CHANGED => self.on_team_changed(&data),
            crate::protocol::task_draft::events::TASK_GRAPH_CHANGED => {
                self.on_task_graph_changed(&data);
            }
            #[cfg(not(feature = "me"))]
            crate::protocol::services::events::QUOTA_CHANGED => self.on_quota_changed(&data),
            crate::protocol::settings_write::events::SETTINGS_CHANGED => {
                self.on_settings_changed(&data);
                self.on_memory_event(name, &data);
            }
            crate::protocol::memory::events::THREAD_MEMORY_CHANGED => {
                self.on_memory_event(name, &data);
            }
            crate::protocol::folders::events::FOLDERS_CHANGED => crate::folders::on_changed(&data),
            #[cfg(feature = "me")]
            _ if crate::me_models::is_push(name) => self.on_me_core_status(&data),
            _ if crate::oauth::Domain::of_event(name).is_some() => {
                self.on_oauth_completed(name, &data);
            }
            _ => {}
        }
    }

    /// 宿主查到新的更新策略：换状态栏提示；刚变成强制更新时再出一张卡片。
    pub(super) fn on_update_policy(&mut self, data: &Value) {
        let next = UpdateNotice::parse(data);
        let was_forced = self.update.as_ref().is_some_and(|n| n.force);
        let now_forced = next.as_ref().is_some_and(|n| n.force);
        self.update = next;
        self.host.set_update(data);
        if now_forced && !was_forced {
            self.show_update_required();
        }
    }

    pub(super) fn show_update_required(&mut self) {
        let Some(notice) = &self.update else {
            return;
        };
        let message = notice.required_message();
        self.transcript.push(Block::Error {
            title: t(REQUIRED_TITLE),
            message,
        });
    }

    fn on_frame(&mut self, frame: &Value) {
        let kind = s(frame, "type");
        if kind == frames::DONE {
            return;
        }
        if kind == frames::QUESTION {
            self.take_question(frame);
            return;
        }
        if let Some(turn) = self.turn.as_mut() {
            turn.saw_harness_plan |= kind == FRAME_HARNESS_PLAN;
            turn.saw_error |= kind == frames::ERROR;
        }
        #[cfg(not(feature = "me"))]
        if kind == frames::ERROR {
            self.turn_denied(frame);
        }
        self.harness_frame(frame);
        let added = self.transcript.apply(frame);
        if let Some(turn) = self.turn.as_mut() {
            turn.tools += added;
        }
        self.plan_frame(kind, frame);
        if kind == frames::PERMISSION {
            self.take_approval(frame);
        }
    }

    /// 发一条消息；一轮在跑时先排队。
    pub fn submit(&mut self, text: String) {
        if self.turn.is_some() {
            // 办公室里先转给还在跑的负责人，转到了就不排队（`team::lead`）。
            let Some(note) = self.queued_note(&text) else {
                return;
            };
            self.queued.push_back(text);
            self.flash(t(note));
            return;
        }
        self.send(&text);
    }

    fn send(&mut self, text: &str) {
        self.send_turn_with(text, TurnSendExtras::default());
    }

    /// 发一轮，带上当前模式和附带参数（计划执行 / 修订、Complex 续跑用）。
    pub fn send_turn_with(&mut self, text: &str, extras: TurnSendExtras) {
        // 强制更新：不发，把这句话放回输入框（输入框是空的时候），给出下载说明。
        if self.update.as_ref().is_some_and(|n| n.force) {
            if self.editor.is_empty() {
                self.editor.set_text(text);
            }
            return self.show_update_required();
        }
        #[cfg(not(feature = "me"))]
        if self.password_blocked(text) {
            return;
        }
        // 任务 / 办公室对话只读：不发，放回输入框。
        if let Some(reason) = self.read_only_reason() {
            if self.editor.is_empty() {
                self.editor.set_text(text);
            }
            return self.warn(reason);
        }
        if self.thread.is_none() && !self.create_thread(None, "") {
            return;
        }
        let thread_id = self
            .thread
            .as_ref()
            .map(|t| t.id.clone())
            .unwrap_or_default();
        let mut params = json!({ "thread_id": thread_id, "text": text });
        if let Some(model) = &self.model {
            params["model"] = Value::from(model.clone());
        }
        if let Some(effort) = &self.effort {
            params["effort"] = Value::from(effort.clone());
        }
        if let Some(mode) = self.mode_param() {
            params["mode"] = Value::from(mode);
        }
        self.office_turn_params(&mut params, text);
        extras.apply(&mut params);
        // 宿主说「这条对话别处在跑」时要把刚放上去的用户块撤掉。
        let (blocks_before, start_before) =
            (self.transcript.blocks.len(), self.transcript.turn_start);
        self.transcript
            .begin_turn(extras.display_text.as_deref().unwrap_or(text));
        // 等应答期间到的「一轮开始」是这一轮自己的回声（见 `crate::sync`）。
        self.sync.sending = true;
        let sent = self.call(methods::TURN_SEND, params);
        self.sync.sending = false;
        match sent {
            Ok(result) => {
                let mode = Mode::from_wire(s(&result, "mode")).unwrap_or(self.modes.current);
                self.turn = Some(Turn::new(s(&result, "stream_id").to_owned(), mode));
                self.mode_sent();
                if let Some(thread) = self.thread.as_mut().filter(|t| t.title.is_empty()) {
                    thread.title = local_title(text);
                }
                if let Some(model) = result.get("model").and_then(Value::as_str) {
                    self.model = Some(model.to_owned());
                }
            }
            Err(error) if error.code == codes::UPDATE_REQUIRED => {
                // 宿主先于推送拒了（策略刚变）：按它的说法出卡片。
                self.transcript.push(Block::Error {
                    title: t(REQUIRED_TITLE),
                    message: error.to_string(),
                });
            }
            Err(error) if crate::team_gate::keeps_draft(&error.code) => {
                // 另一个终端窗口 / 图形版 / 手机正在这条对话上跑一轮：撤回本地的用户块，
                // 话放回输入框，等那一轮结束（`threads_changed` 会带回它的内容）再发。
                self.transcript.blocks.truncate(blocks_before);
                self.transcript.turn_start = start_before;
                if self.editor.is_empty() {
                    self.editor.set_text(text);
                }
                self.warn(error.to_string());
            }
            Err(error) if error.code == codes::MODE_UNSUPPORTED => {
                // 这条对话的模式终端发不了：话放回输入框，按宿主的说法提示。
                if self.editor.is_empty() {
                    self.editor.set_text(text);
                }
                self.warn(error.to_string());
            }
            Err(error) => self.fail(&error),
        }
    }

    pub fn create_thread(&mut self, workspace: Option<&str>, title: &str) -> bool {
        let mut params = json!({ "title": title });
        if let Some(workspace) = workspace {
            params["workspace"] = Value::from(workspace);
        }
        match self.call(methods::THREADS_CREATE, params) {
            Ok(created) => {
                // 自己建的对话随后会推回声（`messages`）：不要拿空历史把屏清掉。
                self.sync.mark_own_change(std::time::Instant::now());
                let workspace = created
                    .get("workspace_uuid")
                    .and_then(Value::as_str)
                    .and_then(|uuid| self.workspace_name(uuid));
                self.thread = Some(ThreadRef {
                    id: s(&created, "id").to_owned(),
                    title: title.to_owned(),
                    workspace,
                });
                true
            }
            Err(error) => {
                self.fail(&error);
                false
            }
        }
    }

    pub fn abort_turn(&mut self) {
        let Some(turn) = self.turn.as_mut() else {
            return self.flash(t("tui:chat.noTurn"));
        };
        if turn.aborting {
            return;
        }
        turn.aborting = true;
        let stream_id = turn.stream_id.clone();
        self.prompts.clear();
        self.queued.clear();
        self.flash(t("tui:chat.aborting"));
        if let Err(error) = self.call(methods::TURN_ABORT, json!({ "stream_id": stream_id })) {
            self.fail(&error);
        }
    }

    fn on_turn_end(&mut self, data: &Value) {
        let turn = self.turn.take();
        let tools = self.transcript.end_turn();
        let shown = turn.as_ref().is_some_and(|t| t.saw_error);
        if let Some(error) = data.get("error").and_then(Value::as_str).filter(|_| !shown) {
            self.transcript.push(Block::Error {
                title: t("tui:chat.turnError"),
                message: error.to_owned(),
            });
        }
        let aborted = turn.as_ref().is_some_and(|t| t.aborting);
        let ended_normally = !aborted && data.get("error").is_none_or(Value::is_null);
        self.plan_turn_end(ended_normally);
        if let Some(turn) = &turn {
            if fell_back_to_lite(turn.mode, turn.saw_harness_plan, ended_normally) {
                self.notice(t("tui:mode.fellBack"));
            }
        }
        // 待办条轮末收回对话流：展开状态一并收起。
        self.transcript.todo_expanded = false;
        let secs = turn.as_ref().map_or(0, |t| t.started.elapsed().as_secs());
        let verdict = if aborted {
            "tui:chat.turn.aborted"
        } else {
            "tui:chat.turn.done"
        };
        let mut parts = vec![t(verdict)];
        parts.push(t!(
            "tui:chat.turn.elapsed",
            time = crate::text::duration(secs)
        ));
        if tools > 0 {
            parts.push(t!("tui:chat.turn.tools", count = tools));
        }
        parts.push(clock());
        self.transcript.push(Block::Divider(parts.join(" · ")));
        if let Some(items) = data.get("changed").and_then(Value::as_array) {
            if !items.is_empty() {
                self.transcript.push(Block::Changes {
                    heading: t!("tui:chat.turn.changed", count = items.len()),
                    items: items.iter().map(change_of).collect(),
                });
            }
        }
        self.prompts.clear();
        self.card_folded = false;
        let complex = turn.as_ref().is_some_and(|t| t.mode == Mode::AgentComplex);
        let error = data.get("error").and_then(Value::as_str);
        self.harness_turn_end(complex, !ended_normally, error);
        self.sync_after_own_turn();
        if let Some(next) = self.queued.pop_front() {
            self.send(&next);
        }
    }
}

#[cfg(test)]
#[path = "turn_tests.rs"]
mod tests;
