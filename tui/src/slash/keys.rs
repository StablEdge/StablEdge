//! 「/」浮层的按键、选中和拉能力目录（挂在 App 上）。

use super::*;

impl App {
    /// 输入变了以后：该开就开、该关就关、筛选词跟着变（办公室的 `@` 补全也在这里跟着变）。
    pub fn sync_slash(&mut self) {
        self.sync_mention();
        let found = trigger(&self.editor.text_before_cursor());
        match (found, &mut self.overlay) {
            (Some((line_start, filter)), Some(Overlay::Slash(menu))) => {
                if menu.filter != filter {
                    menu.cursor = 0;
                }
                menu.filter = filter;
                menu.line_start = line_start;
            }
            (Some((line_start, filter)), None) => {
                self.load_capabilities();
                self.overlay = Some(Overlay::Slash(SlashMenu {
                    tab: TAB_ALL,
                    cursor: 0,
                    line_start,
                    filter,
                }));
            }
            (None, Some(Overlay::Slash(_))) => self.overlay = None,
            _ => {}
        }
    }

    /// 能力目录还没拉（或作废了）就拉一次。
    pub(crate) fn load_capabilities(&mut self) {
        if self.capabilities.is_some() {
            return;
        }
        let caps = match self.call(methods::CAPABILITIES_LIST, json!({})) {
            Ok(v) => parse_capabilities(&v, &self.host),
            Err(_) => Vec::new(),
        };
        self.capabilities = Some(caps);
    }

    /// 浮层开着时的按键；返回 false 交给输入框。
    pub fn slash_key(&mut self, key: KeyEvent) -> bool {
        let caps = self.capabilities.clone().unwrap_or_default();
        let Some(Overlay::Slash(menu)) = &mut self.overlay else {
            return false;
        };
        let picks = menu.picks(&caps);
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Esc => self.overlay = None,
            KeyCode::Up => menu.cursor = menu.cursor.saturating_sub(1),
            KeyCode::Down => menu.cursor = (menu.cursor + 1).min(picks.len().saturating_sub(1)),
            KeyCode::Right if ctrl => {
                menu.tab = (menu.tab + 1) % TABS.len();
                menu.cursor = 0;
            }
            KeyCode::Left if ctrl => {
                menu.tab = (menu.tab + TABS.len() - 1) % TABS.len();
                menu.cursor = 0;
            }
            KeyCode::Enter | KeyCode::Tab => {
                let Some(&pick) = picks.get(menu.cursor) else {
                    self.overlay = None;
                    return key.code == KeyCode::Tab;
                };
                let filter_len = menu.filter.chars().count() + 1;
                self.overlay = None;
                self.choose(pick, &caps, filter_len, key.code == KeyCode::Tab);
            }
            _ => return false,
        }
        true
    }

    fn choose(&mut self, pick: Pick, caps: &[Capability], typed: usize, complete_only: bool) {
        match pick {
            Pick::Command(i) => {
                let c = &COMMANDS[i];
                // args 可能存语言键：按渲染后的文字判断。
                let needs_args = crate::commands::desc_text(c.args).starts_with('<');
                if complete_only || needs_args {
                    self.editor.set_text(&format!("/{} ", c.name));
                } else {
                    self.editor.clear();
                    self.run_command(c.name);
                }
            }
            Pick::Cap(i) => {
                let cap = &caps[i];
                if !cap.available {
                    let text = t!(
                        "tui:chat.slash.unavailable",
                        name = cap.name,
                        reason = cap.note
                    );
                    return self.flash(text);
                }
                self.editor.remove_before(typed);
                if cap.auth_entry && !complete_only {
                    return self.slash_auth(&cap.kind, &cap.id, &cap.name);
                }
                self.editor.insert_chip(Chip {
                    kind: cap.kind.clone(),
                    id: cap.id.clone(),
                    name: cap.name.clone(),
                    available: true,
                });
            }
        }
    }
}
