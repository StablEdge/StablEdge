//! 键盘（设计稿 §11）：先给浮层和卡片，再给全局快捷键，最后给输入框。

use std::time::Instant;

use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};

use super::{App, Overlay, Screen, Splash, FLASH_FOR};
use crate::i18n::t;
use crate::msg::Phase;
use crate::transcript::{expand_target, ExpandTarget};

fn ctrl(key: &KeyEvent, c: char) -> bool {
    key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char(c)
}

/// 打开模型浮层的键：Windows 是 Ctrl+M，其他平台 Ctrl+M 就是回车，用 Alt+M。
fn model_key(key: &KeyEvent) -> bool {
    let wanted = if cfg!(windows) {
        KeyModifiers::CONTROL
    } else {
        KeyModifiers::ALT
    };
    key.modifiers.contains(wanted) && matches!(key.code, KeyCode::Char('m' | 'M'))
}

impl App {
    pub(super) fn on_input(&mut self, event: Event) {
        match event {
            Event::Key(key) => self.on_key(key),
            Event::Paste(text) => self.on_paste(&text),
            Event::Resize(..) => self.on_resize(),
            Event::Mouse(mouse) => self.on_mouse(mouse),
            _ => {}
        }
    }

    /// 这次 Ctrl+C 和上一次隔得够近（[`FLASH_FOR`] 内）就算连按两次。
    pub fn ctrl_c_twice(&mut self) -> bool {
        let now = Instant::now();
        let twice = self
            .last_ctrl_c
            .is_some_and(|t| now.duration_since(t) <= FLASH_FOR);
        self.last_ctrl_c = Some(now);
        twice
    }

    /// 同 [`Self::ctrl_c_twice`]，看的是 Esc。
    pub fn esc_twice(&mut self) -> bool {
        let now = Instant::now();
        let twice = self
            .last_esc
            .is_some_and(|t| now.duration_since(t) <= FLASH_FOR);
        self.last_esc = Some(now);
        twice
    }

    fn on_paste(&mut self, text: &str) {
        // 掩码框最先：凭据不能落进别的输入行。
        if self.secret_prompt_paste(text) {
            return;
        }
        if self.focus_paste(text)
            || self.oauth_paste(text)
            || self.card_paste(text)
            || self.manage_paste(text)
            || self.connect_paste(text)
        {
            return;
        }
        match &self.screen {
            #[cfg(not(feature = "me"))]
            Screen::Login(_) => {
                for ch in text.chars().filter(|c| !c.is_control()) {
                    self.login_key(KeyEvent::new(KeyCode::Char(ch), KeyModifiers::NONE));
                }
            }
            Screen::Chat if self.prompts.is_empty() || self.card_folded => {
                self.editor.insert_str(text);
                self.sync_slash();
            }
            _ => {}
        }
    }

    pub(super) fn on_key(&mut self, key: KeyEvent) {
        match &self.screen {
            Screen::Splash(splash) => {
                let failed = splash.failed.is_some();
                if ctrl(&key, 'c')
                    || (failed && matches!(key.code, KeyCode::Char('q' | 'Q') | KeyCode::Esc))
                {
                    self.quit = true;
                } else if failed && matches!(key.code, KeyCode::Char('r' | 'R')) {
                    self.screen = Screen::Splash(Splash {
                        phase: Phase::Connecting,
                        started: std::time::Instant::now(),
                        failed: None,
                    });
                    self.start_connect();
                }
            }
            #[cfg(not(feature = "me"))]
            Screen::Login(_) => self.login_key(key),
            Screen::Chat => self.chat_key(key),
            Screen::OldGui => self.quit = true,
        }
    }

    fn chat_key(&mut self, key: KeyEvent) {
        if ctrl(&key, 'c') {
            self.modes.confirm = None;
            #[cfg(not(feature = "me"))]
            {
                self.modes.team.mention = None;
            }
            return self.ctrl_c();
        }
        // 手机配对确认卡最优先（60 秒内要回，盖在任何浮层上面）。
        if self.pair_prompt_key(key) {
            return;
        }
        if self.mode_confirm_key(key) || self.oauth_key(key) {
            return;
        }
        match self.overlay.take() {
            Some(Overlay::Model(picker)) => return self.model_key(picker, key),
            Some(Overlay::Mode(picker)) => return self.mode_picker_key(picker, key),
            Some(Overlay::Focus(panel)) => return self.focus_panel_key(panel, key),
            Some(Overlay::Mobile(panel)) => return self.mobile_key(panel, key),
            Some(Overlay::Manage(panel)) => return self.manage_key(panel, key),
            Some(Overlay::ThreadsManage(card)) => return self.manage_card_key(card, key),
            Some(Overlay::Connect(panel)) => return self.connect_key(panel, key),
            Some(Overlay::SyncPanels(panel)) => return self.sync_panels_key(panel, key),
            Some(Overlay::Git(panel)) => return self.git_key(panel, key),
            Some(Overlay::Secret(prompt)) => return self.secret_prompt_key(prompt, key),
            #[cfg(not(feature = "me"))]
            Some(Overlay::Team(card)) => return self.team_card_key(card, key),
            #[cfg(not(feature = "me"))]
            Some(Overlay::AuditNotice(card)) => return self.audit_notice_key(card, key),
            Some(Overlay::AccountData(panel)) => return self.account_data_key(panel, key),
            Some(Overlay::Memory(panel)) => return self.memory_panel_key(panel, key),
            #[cfg(feature = "me")]
            Some(Overlay::MeModels(panel)) => return self.me_models_key(panel, key),
            Some(Overlay::Help) => {
                if !matches!(key.code, KeyCode::Esc | KeyCode::F(1) | KeyCode::Char('q')) {
                    self.overlay = Some(Overlay::Help);
                }
                return;
            }
            other => self.overlay = other,
        }
        // 滚动键排在卡片、方案卡、Complex 卡前面：它们都不用 PgUp / PgDn / Shift+↑↓ / Ctrl+Home / Ctrl+End（方案卡的 ↑↓ 选问题不看修饰键，放后面会把 Shift+↑ 吃掉）。
        if self.scroll_key(key) {
            return;
        }
        if !self.prompts.is_empty() && !self.card_folded {
            if ctrl(&key, 'o') {
                return self.expand();
            }
            if self.card_key(key) {
                self.card_expanded = false;
                return;
            }
        }
        // 办公室的 `@` 补全开着时 ↑↓ / Enter / Esc 归它（`team::mention`）。
        if self.mention_key(key) {
            return;
        }
        // 方案卡停靠时先给它（显示上也排在 Complex 卡前面）。
        if self.plan_key(key) {
            return;
        }
        if self.harness_key(key) {
            return;
        }
        if self.global_key(key) {
            return;
        }
        if self.slash_key(key) {
            return;
        }
        self.editor_key(key);
        self.sync_slash();
    }

    /// Ctrl+O 优先级链：审批卡 > 运行中停靠的待办条 > 最近的工具组（`transcript::expand_target`）。
    fn expand(&mut self) {
        let card_open = !self.prompts.is_empty() && !self.card_folded;
        let docked = self.transcript.docked_todo(self.turn.is_some()).is_some();
        match expand_target(card_open, docked) {
            ExpandTarget::Card => self.card_expanded = !self.card_expanded,
            ExpandTarget::Todo => self.transcript.todo_expanded = !self.transcript.todo_expanded,
            ExpandTarget::ToolGroup => {
                if !self.transcript.toggle_last_group() {
                    self.flash(t("tui:todo.noToolGroup"));
                }
            }
        }
    }

    fn ctrl_c(&mut self) {
        if let Some(overlay) = self.overlay.take() {
            return self.drop_overlay(overlay);
        }
        if self.turn.is_some() {
            return self.abort_turn();
        }
        if !self.editor.is_empty() {
            return self.editor.clear();
        }
        if self.ctrl_c_twice() {
            self.quit = true;
        } else {
            self.flash(t!("tui:chat.pressCtrlCAgain"));
        }
    }

    /// 全局快捷键；返回 true 表示处理了。
    fn global_key(&mut self, key: KeyEvent) -> bool {
        if model_key(&key) {
            self.open_model_picker();
        } else if ctrl(&key, 't') {
            self.transcript.show_thinking = !self.transcript.show_thinking;
        } else if ctrl(&key, 'o') {
            self.expand();
        } else if ctrl(&key, 'p') {
            self.cycle_mode();
        } else if ctrl(&key, 'l') {
            // 先整屏清空重画（清掉终端上的残影），再照旧列出对话。
            self.redraw_all();
            self.run_command("threads");
            self.threads_list_hint();
        } else if ctrl(&key, 'd') {
            self.run_command("changes");
        } else if ctrl(&key, 'b') {
            self.toggle_sidebar();
        } else if ctrl(&key, 'n') {
            self.run_command("window");
        } else if ctrl(&key, 'e') && crate::manage::available() {
            self.manage_shortcut();
        } else if key.code == KeyCode::F(1) {
            self.overlay = Some(Overlay::Help);
        } else if key.code == KeyCode::Esc && self.overlay.is_none() {
            // 运行中 Esc 直接中止这一轮（设计稿 03）；空闲时连按两次清空输入。
            if self.turn.is_some() {
                self.abort_turn();
            } else if self.editor.is_empty() {
                // 空输入框的 Esc 留给专注：放弃等小窗，或连按两次结束专注。
                return self.focus_esc();
            } else if self.esc_twice() {
                self.editor.clear();
            } else {
                self.flash(t!("tui:chat.pressEscAgain"));
            }
        } else if key.code == KeyCode::Enter
            && self.card_folded
            && self.editor.is_empty()
            && !self.prompts.is_empty()
        {
            self.card_folded = false;
        } else {
            return false;
        }
        true
    }

    fn editor_key(&mut self, key: KeyEvent) {
        let newline = ctrl(&key, 'j')
            || (key.code == KeyCode::Enter
                && key
                    .modifiers
                    .intersects(KeyModifiers::SHIFT | KeyModifiers::ALT));
        if newline {
            return self.editor.insert_char('\n');
        }
        let e = &mut self.editor;
        match key.code {
            KeyCode::Enter => self.enter(),
            KeyCode::Up => {
                if !e.up() {
                    e.browse(true);
                }
            }
            KeyCode::Down => {
                if !e.down() {
                    e.browse(false);
                }
            }
            KeyCode::Left => e.left(),
            KeyCode::Right => e.right(),
            KeyCode::Home => e.home(),
            KeyCode::End => e.end(),
            KeyCode::Backspace => e.backspace(),
            KeyCode::Delete => e.delete(),
            KeyCode::Tab => e.insert_str("  "),
            KeyCode::Char(c)
                if !key
                    .modifiers
                    .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) =>
            {
                e.insert_char(c);
            }
            _ => {}
        }
    }

    fn enter(&mut self) {
        if self.editor.is_empty() {
            return;
        }
        if self.disconnected {
            return self.flash(self.disconnected_hint());
        }
        let plain = self.editor.plain();
        let is_command = plain.starts_with('/')
            && !self
                .editor
                .items
                .iter()
                .any(|i| matches!(i, crate::editor::Item::Chip(_)));
        let out = self.editor.take();
        if is_command {
            return self.run_command(out.text.trim_start_matches('/'));
        }
        if out.has_disabled {
            self.flash(t!("tui:chat.disabledChips"));
        }
        self.remember_member_chips(&out.text, out.member_ids);
        self.submit(out.text);
    }
}
