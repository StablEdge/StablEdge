//! 专注浮层的按键（草案「客户端交互」）：
//! 选目标时 ↑↓ 移动、空格勾选 / 移除、Enter 确认或打开小窗、Delete 移除已选、Ctrl+R 重拉终端、
//! Esc 关闭（在等小窗时先放弃等待）；写工作要求时 Enter 开始、Shift+Enter / Ctrl+J 换行、Esc 返回。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

use super::{App, Overlay};
use crate::focus::panel::{Action, Row};
use crate::focus::{Panel, PanelMode, PickPurpose, Stage};
use crate::i18n::t;

/// 按完一个键之后浮层怎么办。
enum Next {
    Open,
    Close,
    Submit,
}

fn is_ctrl(key: &KeyEvent, c: char) -> bool {
    key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char(c)
}

fn is_newline(key: &KeyEvent) -> bool {
    is_ctrl(key, 'j')
        || (key.code == KeyCode::Enter
            && key
                .modifiers
                .intersects(KeyModifiers::SHIFT | KeyModifiers::ALT))
}

impl App {
    pub(super) fn focus_panel_key(&mut self, mut panel: Box<Panel>, key: KeyEvent) {
        let next = match panel.stage {
            Stage::Select => self.focus_select_key(&mut panel, key),
            Stage::Requirement => focus_requirement_key(&mut panel, key),
        };
        match next {
            Next::Open => self.overlay = Some(Overlay::Focus(panel)),
            Next::Close => {}
            Next::Submit => self.focus_submit(panel),
        }
    }

    fn focus_select_key(&mut self, panel: &mut Panel, key: KeyEvent) -> Next {
        if panel.picking {
            // 小窗开着：只认 Esc（放弃本地等待，小窗由宿主自己收），其余键不动。
            if key.code == KeyCode::Esc {
                panel.picking = false;
                self.focus.pick = None;
                self.flash(t("tui:focus.pick.abandoned"));
            }
            return Next::Open;
        }
        if is_ctrl(&key, 'r') {
            self.load_focus_terminals(panel);
            panel.clamp();
            return Next::Open;
        }
        let action = match key.code {
            KeyCode::Esc => return Next::Close,
            KeyCode::Up => {
                panel.up();
                Action::None
            }
            KeyCode::Down => {
                panel.down();
                Action::None
            }
            KeyCode::Char(' ') => panel.space(),
            KeyCode::Enter => panel.enter(),
            KeyCode::Delete | KeyCode::Backspace => {
                if let Some(Row::Chosen(i)) = panel.current() {
                    panel.remove_chosen(i);
                }
                Action::None
            }
            _ => Action::None,
        };
        match action {
            Action::None => Next::Open,
            Action::Pick => {
                let initial = (panel.visual_count() > 0).then(|| panel.initial());
                panel.picking = self.start_pick(PickPurpose::Panel, initial);
                Next::Open
            }
            Action::Confirmed if panel.mode == PanelMode::Add => Next::Submit,
            Action::Confirmed => Next::Open,
        }
    }

    /// 粘贴：浮层开着就归浮层（只有写工作要求时才收下），返回是否吞掉了。
    pub(super) fn focus_paste(&mut self, text: &str) -> bool {
        let Some(Overlay::Focus(panel)) = &mut self.overlay else {
            return false;
        };
        if panel.stage == Stage::Requirement {
            panel.type_requirement(text);
        }
        true
    }
}

fn focus_requirement_key(panel: &mut Panel, key: KeyEvent) -> Next {
    if is_newline(&key) {
        panel.type_requirement("\n");
        return Next::Open;
    }
    let e = &mut panel.requirement;
    match key.code {
        KeyCode::Enter => return Next::Submit,
        KeyCode::Esc => {
            panel.stage = Stage::Select;
            panel.notice = None;
        }
        KeyCode::Up => {
            e.up();
        }
        KeyCode::Down => {
            e.down();
        }
        KeyCode::Left => e.left(),
        KeyCode::Right => e.right(),
        KeyCode::Home => e.home(),
        KeyCode::End => e.end(),
        KeyCode::Backspace => {
            e.backspace();
            panel.notice = None;
        }
        KeyCode::Delete => {
            e.delete();
            panel.notice = None;
        }
        KeyCode::Char(c)
            if !key
                .modifiers
                .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) =>
        {
            panel.type_requirement(c.encode_utf8(&mut [0; 4]));
        }
        _ => {}
    }
    Next::Open
}
