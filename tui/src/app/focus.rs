//! 专注挂在 App 上的部分：`/focus` 命令、浮层的打开与提交、发起小窗（异步 `focus.pick`）、
//! 两次 Esc 结束。回包与宿主推送在 `focus_events`，按键在 `focus_keys`。

use std::time::Instant;

use serde_json::{json, Value};

use super::{App, Overlay, FLASH_FOR};
use crate::focus::text::{error_text, stopped_text, STOP_REQUESTED};
use crate::focus::{add_client_identity, Panel, PanelMode, PendingPick, PickPurpose};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::protocol::focus::{parse_terminals, FocusCaps, Watch};
use crate::protocol::{codes, methods};
use crate::transcript::Block;

/// 专注中不让用的命令：它们会换掉当前对话，专注条和自动轮就对不上了。
const THREAD_SWITCHING: [&str; 5] = ["use", "new", "open", "login", "logout"];

impl App {
    /// 现在是不是在专注（切模式经 `App::focus_active` 据此拒绝）。
    pub fn is_focusing(&self) -> bool {
        self.focus.is_active()
    }

    /// 命令入口：专注中挡住会换对话的命令。
    pub fn focus_blocks_command(&mut self, name: &str) -> bool {
        if !self.is_focusing() || !THREAD_SWITCHING.contains(&name) {
            return false;
        }
        self.flash(t("tui:focus.locked.thread"));
        true
    }

    /// `/focus [add | remove <序号> | edit <序号> | stop]`。
    pub fn focus_command(&mut self, args: &str) {
        let (sub, rest) = args
            .split_once(char::is_whitespace)
            .map_or((args, ""), |(s, r)| (s, r.trim()));
        match sub {
            "" if self.is_focusing() => self.focus_list(),
            "" | "add" => {
                let mode = if self.is_focusing() {
                    PanelMode::Add
                } else {
                    PanelMode::Start
                };
                self.open_focus_panel(mode);
            }
            "remove" | "rm" => self.focus_remove(rest),
            "edit" => self.focus_edit(rest),
            "stop" => self.focus_stop(),
            _ => self.flash(t("tui:focus.command.usage")),
        }
    }

    fn open_focus_panel(&mut self, mode: PanelMode) {
        // 上次浮层被 Ctrl+C 关掉时留下的等待，作废。
        if matches!(&self.focus.pick, Some(p) if p.purpose == PickPurpose::Panel) {
            self.focus.pick = None;
        }
        self.refresh_focus_caps();
        let Some(caps) = self.focus.caps.clone().filter(FocusCaps::supported) else {
            return self.flash(t("tui:focus.unsupported"));
        };
        let mut panel = Panel::new(mode, &caps, self.focus.status.as_ref());
        if caps.terminals {
            self.load_focus_terminals(&mut panel);
        }
        self.overlay = Some(Overlay::Focus(Box::new(panel)));
    }

    pub(super) fn load_focus_terminals(&mut self, panel: &mut Panel) {
        match self.call(methods::FOCUS_TERMINALS_LIST, json!({})) {
            Ok(rows) => {
                panel.terminals = parse_terminals(&rows);
                panel.terminals_error = None;
            }
            Err(error) => panel.terminals_error = Some(error_text(&error)),
        }
    }

    /// 打开浮层前重新探测一次（宿主缓存 30 秒）；老宿主没有这个方法就沿用 `hello` 里的。
    fn refresh_focus_caps(&mut self) {
        if self.focus.caps.is_none() {
            return;
        }
        if let Ok(v) = self.call(methods::FOCUS_CAPABILITIES, json!({})) {
            if let Some(caps) = self.host.restrict_focus(FocusCaps::parse(&v)) {
                self.focus.caps = Some(caps);
            }
        }
    }

    fn focus_list(&mut self) {
        if let Some(status) = &self.focus.status {
            let lines = crate::ui::focus::status_lines(&self.theme, status);
            self.transcript.push(Block::Lines(lines));
        }
    }

    /// `/focus remove|edit <序号>` 的目标；不在专注或序号不对时提示并返回 `None`。
    fn focus_watch_arg(&mut self, args: &str) -> Option<Watch> {
        if !self.is_focusing() {
            self.flash(t("tui:focus.error.notActive"));
            return None;
        }
        let found = args
            .parse::<usize>()
            .ok()
            .and_then(|n| self.focus.watch(n).cloned());
        if found.is_none() {
            self.flash(tf("tui:focus.badIndex", &[("n", args)]));
        }
        found
    }

    pub(super) fn focus_thread(&self) -> String {
        self.focus
            .thread_id()
            .or(self.thread.as_ref().map(|t| t.id.as_str()))
            .unwrap_or_default()
            .to_owned()
    }

    fn focus_remove(&mut self, args: &str) {
        let Some(watch) = self.focus_watch_arg(args) else {
            return;
        };
        let params = json!({ "thread_id": self.focus_thread(), "watch_ids": [watch.watch_id] });
        match self.call(methods::FOCUS_REMOVE, params) {
            Ok(v) => {
                self.set_focus_status(&v);
                self.notice(tf("tui:focus.removed", &[("name", &watch.label)]));
            }
            Err(error) => self.focus_fail(&error),
        }
    }

    fn focus_edit(&mut self, args: &str) {
        let Some(watch) = self.focus_watch_arg(args) else {
            return;
        };
        if !watch.is_visual() {
            return self.flash(t("tui:focus.edit.notVisual"));
        }
        let Some(initial) = self.focus.edit_initial(&watch) else {
            return self.flash(t("tui:focus.edit.unknown"));
        };
        let purpose = PickPurpose::Edit {
            watch_id: watch.watch_id.clone(),
            key: watch.key.clone(),
        };
        self.start_pick(purpose, Some(initial));
    }

    pub fn focus_stop(&mut self) {
        self.focus.esc_armed = None;
        if !self.is_focusing() {
            return self.flash(t("tui:focus.error.notActive"));
        }
        match self.call(
            methods::FOCUS_STOP,
            json!({ "thread_id": self.focus_thread() }),
        ) {
            // `focus_stopped` 推送可能先到并已提示过，这里只补没提示的情况。
            Ok(_) => {
                if self.focus.status.take().is_some() {
                    self.notice(stopped_text(STOP_REQUESTED));
                }
            }
            Err(error) if error.code == codes::FOCUS_NOT_ACTIVE => {
                self.focus.status = None;
                self.flash(t("tui:focus.error.notActive"));
            }
            Err(error) => self.focus_fail(&error),
        }
    }

    /// 发 `focus.pick`，不等回包（小窗可能开好几分钟）；回包在 [`App::on_reply`]。
    pub(super) fn start_pick(&mut self, purpose: PickPurpose, initial: Option<Value>) -> bool {
        if self.focus.pick.is_some() {
            self.flash(t("tui:focus.pick.busy"));
            return false;
        }
        let mut params = json!({});
        if let Some(initial) = initial {
            params["initial"] = initial;
        }
        add_client_identity(&mut params);
        let Some(bridge) = self.bridge.as_mut() else {
            return false;
        };
        match bridge.request(methods::FOCUS_PICK, params) {
            Ok(id) => {
                self.focus.pick = Some(PendingPick { id, purpose });
                true
            }
            Err(message) => {
                self.focus_fail(&RemoteError {
                    message,
                    ..RemoteError::default()
                });
                false
            }
        }
    }

    /// 浮层确认：新开走 `focus.start`，追加走 `focus.add`；失败时浮层留着好改。
    pub(super) fn focus_submit(&mut self, panel: Box<Panel>) {
        let ok = match panel.mode {
            PanelMode::Add => self.focus_add_entries(&panel.chosen),
            PanelMode::Start => self.focus_start(&panel),
        };
        if !ok {
            self.overlay = Some(Overlay::Focus(panel));
        }
    }

    fn focus_start(&mut self, panel: &Panel) -> bool {
        if self.thread.is_none() && !self.create_thread(None, "") {
            return false;
        }
        let thread_id = self
            .thread
            .as_ref()
            .map(|t| t.id.clone())
            .unwrap_or_default();
        let mut params = json!({
            "thread_id": thread_id,
            "requirement": panel.requirement_text(),
            "targets": panel.specs(),
        });
        add_client_identity(&mut params);
        match self.call(methods::FOCUS_START, params) {
            Ok(v) => {
                self.focus.remember(&panel.chosen);
                self.set_focus_status(&v);
                let count = self
                    .focus
                    .status
                    .as_ref()
                    .map_or(panel.chosen.len(), |s| s.watches.len());
                self.notice(tf("tui:focus.started", &[("count", &count.to_string())]));
                true
            }
            Err(error) => {
                self.focus_fail(&error);
                false
            }
        }
    }

    /// 输入框为空、没有别的浮层时的 Esc：先放弃等「改屏蔽裁切」的小窗，再是两次确认结束专注。
    pub(super) fn focus_esc(&mut self) -> bool {
        if matches!(&self.focus.pick, Some(p) if p.purpose != PickPurpose::Panel) {
            self.focus.pick = None;
            self.flash(t("tui:focus.pick.abandoned"));
            return true;
        }
        if !self.is_focusing() {
            return false;
        }
        let now = Instant::now();
        let armed = self
            .focus
            .esc_armed
            .is_some_and(|at| now.duration_since(at) <= FLASH_FOR);
        if armed {
            self.focus_stop();
        } else {
            self.focus.esc_armed = Some(now);
            self.flash(t("tui:focus.esc.confirm"));
        }
        true
    }

    pub(super) fn focus_fail(&mut self, error: &RemoteError) {
        self.transcript.push(Block::Error {
            title: t("tui:focus.error.title"),
            message: error_text(error),
        });
    }
}
