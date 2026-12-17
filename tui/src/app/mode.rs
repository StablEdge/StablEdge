//! 会话模式切换（与图形版 `threadModeAction.ts` 对齐）：`/mode` 浮层、Ctrl+P 轮换、按对话记住、
//! 只在下一次发送生效、离开正在跑的 Complex 先确认一行。

use std::collections::HashMap;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;

use super::{App, Overlay};
use crate::i18n::{t, tf};
use crate::mode::{Mode, ThreadMode};
#[cfg(not(feature = "me"))]
use crate::team_gate::{Office, TeamState};

#[derive(Default)]
pub struct ModeState {
    /// 下一次发送用的模式（当前对话，或还没建出来的新对话）。
    pub current: Mode,
    /// 对话记下的是办公室 / 专注（五种能发的模式不记在这）。
    pub thread_kind: Option<ThreadMode>,
    /// 切过还没发的：对话 id → 模式。只在内存，同图形版 `modeByThread`。
    staged: HashMap<String, Mode>,
    /// 离开正在跑的 Complex：等确认的目标模式。
    pub confirm: Option<Mode>,
    /// `/office` 进的办公室（支3）：当前对话就是它时按团队发，见 `App::current_office`。
    /// StablEdge Me 没有。
    #[cfg(not(feature = "me"))]
    pub office: Option<Office>,
    /// 上次 `/office`、`/team` 列出来的办公室、团队、角色（按序号指它们）。StablEdge Me 没有。
    #[cfg(not(feature = "me"))]
    pub team: TeamState,
}

/// `/mode` 浮层：五项，光标停在哪。
pub struct ModePicker {
    pub cursor: usize,
}

impl App {
    /// 下一次发送用的模式。
    pub fn current_mode(&self) -> Mode {
        self.modes.current
    }

    /// 专注中不能切模式（状态来自 `focus.*` 应答和 `focus_status` 推送，见 `app::focus`）。
    pub fn focus_active(&self) -> bool {
        self.is_focusing()
    }

    /// Complex 仍在跑：本连接正在跑的一轮是按 Complex 发的，或这条对话有没走完、能续跑的方案
    /// （「继续 / 放弃」卡在，同图形版有活动方案时切走先确认）。
    pub fn complex_running(&self) -> bool {
        let running = self
            .turn
            .as_ref()
            .is_some_and(|turn| turn.mode == Mode::AgentComplex && !turn.aborting);
        running || self.harness.card.is_some()
    }

    /// 办公室对话只读：返回说明。
    pub fn read_only_reason(&self) -> Option<String> {
        self.modes
            .thread_kind
            .and_then(ThreadMode::read_only_reason)
    }

    /// 进了办公室、而且当前对话就是它（换了对话就不算，不用清）。
    #[cfg(not(feature = "me"))]
    pub fn current_office(&self) -> Option<&Office> {
        let thread = self.thread.as_ref()?;
        self.modes
            .office
            .as_ref()
            .filter(|office| office.thread_id == thread.id)
    }

    /// 当前对话是办公室（StablEdge Me 恒为否，见 `team_gate`）。
    #[cfg(not(feature = "me"))]
    pub fn in_office(&self) -> bool {
        self.current_office().is_some()
    }

    /// `turn.send` 的 `mode`：专注对话又没明确选过时不带，交给宿主判定（专注中宿主自动带专注）；
    /// 办公室也不带，宿主按团队绑定定团队模式。
    pub fn mode_param(&self) -> Option<&'static str> {
        if self.in_office() {
            return None;
        }
        match self.modes.thread_kind {
            Some(ThreadMode::Focus) => None,
            _ => Some(self.modes.current.wire()),
        }
    }

    /// 状态栏显示的模式名。
    pub fn mode_label(&self) -> String {
        if self.in_office() {
            return ThreadMode::Team.label();
        }
        match self.modes.thread_kind {
            Some(kind) => kind.label(),
            None => self.modes.current.label(),
        }
    }

    /// 现在不许切：专注中或只读对话（顺手提示一句）。
    fn switch_blocked(&mut self) -> bool {
        if self.focus_active() {
            self.flash(t("chat:mode.focus.locked"));
            return true;
        }
        if self.in_office() {
            self.flash(t("tui:team.office.modeConflict"));
            return true;
        }
        if let Some(reason) = self.read_only_reason() {
            self.flash(reason);
            return true;
        }
        false
    }

    pub fn open_mode_picker(&mut self) {
        if self.switch_blocked() {
            return;
        }
        let cursor = self.modes.current.index();
        self.overlay = Some(Overlay::Mode(ModePicker { cursor }));
    }

    /// Ctrl+P：轮到下一种。
    pub fn cycle_mode(&mut self) {
        if self.switch_blocked() {
            return;
        }
        self.request_mode(self.modes.current.next());
    }

    /// `/mode [名]`：不带参数开浮层。
    pub fn mode_command(&mut self, args: &str) {
        if args.trim().is_empty() {
            return self.open_mode_picker();
        }
        match Mode::parse(args) {
            Some(mode) if !self.switch_blocked() => self.request_mode(mode),
            Some(_) => {}
            None => self.flash(t("tui:mode.usage")),
        }
    }

    /// 要切到 `mode`：离开正在跑的 Complex 时先挂起等确认。
    pub fn request_mode(&mut self, mode: Mode) {
        let explicit = self.modes.thread_kind.is_none();
        if mode == self.modes.current && explicit {
            let label = mode.label();
            return self.flash(tf("tui:mode.already", &[("mode", &label)]));
        }
        if mode != Mode::AgentComplex
            && self.modes.current == Mode::AgentComplex
            && self.complex_running()
        {
            self.modes.confirm = Some(mode);
            return;
        }
        self.apply_mode(mode);
    }

    fn apply_mode(&mut self, mode: Mode) {
        self.modes.current = mode;
        // 明确选过模式：专注对话也按选的发。
        self.modes.thread_kind = None;
        if let Some(thread) = &self.thread {
            self.modes.staged.insert(thread.id.clone(), mode);
        }
        let label = mode.label();
        let key = if self.turn.is_some() {
            "tui:mode.switchedRunning"
        } else {
            "tui:mode.switched"
        };
        self.flash(tf(key, &[("mode", &label)]));
    }

    /// 确认行挂着时的按键：Enter / Y 确认，Esc / N 继续 Complex；别的键收起确认后照常处理。
    pub(super) fn mode_confirm_key(&mut self, key: KeyEvent) -> bool {
        let Some(target) = self.modes.confirm.take() else {
            return false;
        };
        match key.code {
            KeyCode::Enter | KeyCode::Char('y' | 'Y') => self.apply_mode(target),
            KeyCode::Esc | KeyCode::Char('n' | 'N') => {
                self.flash(t("chat:mode.switchFromComplex.cancel"))
            }
            _ => return false,
        }
        true
    }

    /// 模式浮层开着时的按键（浮层已从 `overlay` 里取出，留着就放回去）。
    pub(super) fn mode_picker_key(&mut self, mut picker: ModePicker, key: KeyEvent) {
        let last = Mode::ALL.len() - 1;
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Esc => return,
            KeyCode::Up => picker.cursor = picker.cursor.saturating_sub(1),
            KeyCode::Down => picker.cursor = (picker.cursor + 1).min(last),
            KeyCode::Char('p' | 'P') if ctrl => picker.cursor = (picker.cursor + 1) % (last + 1),
            KeyCode::Char(c @ '1'..='9') => {
                let i = c as usize - '1' as usize;
                if let Some(mode) = Mode::ALL.get(i) {
                    return self.request_mode(*mode);
                }
            }
            KeyCode::Enter => return self.request_mode(Mode::ALL[picker.cursor.min(last)]),
            _ => {}
        }
        self.overlay = Some(Overlay::Mode(picker));
    }

    /// 打开对话时还原模式：切过还没发的 > 对话记下的 > 缺省 Lite。
    pub fn restore_mode(&mut self, history: &Value) {
        let kind = ThreadMode::from_wire(history.get("mode").and_then(Value::as_str));
        let id = self
            .thread
            .as_ref()
            .map(|t| t.id.clone())
            .unwrap_or_default();
        self.modes.confirm = None;
        if let Some(mode) = self.modes.staged.get(&id).copied() {
            self.modes.current = mode;
            self.modes.thread_kind = None;
            return;
        }
        self.modes.current = match kind {
            Some(ThreadMode::Mode(mode)) => mode,
            _ => Mode::default(),
        };
        self.modes.thread_kind = kind.filter(|k| !matches!(k, ThreadMode::Mode(_)));
    }

    /// 新对话：回到缺省 Lite。
    pub fn reset_mode(&mut self) {
        self.modes.current = Mode::default();
        self.modes.thread_kind = None;
        self.modes.confirm = None;
        self.harness.clear();
    }

    /// 发出去了：宿主已把模式记到对话上，内存里暂存的不再要。
    pub(super) fn mode_sent(&mut self) {
        if let Some(thread) = &self.thread {
            self.modes.staged.remove(&thread.id);
        }
    }
}
