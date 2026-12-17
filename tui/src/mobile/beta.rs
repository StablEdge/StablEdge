//! 「手机连接（Beta）」总闸在终端里的开关：宿主声明了 `beta_settable`（支持 `mobile.beta_set`）才有。
//!
//! - 总闸关着：`/mobile` 仍可用，面板只显示「未开启」视图，Enter / 空格开闸（[`PanelAction::BetaOn`]），
//!   成功后宿主回的新状态 `available: true`，面板随即换成原来的开关 / 添加手机 / 设备列表。
//! - 总闸开着：设备列表之后多一行「关闭手机连接（Beta）」（[`MobilePanel::beta_row`]），Enter 先进二次确认，
//!   只有 Enter / Y 真的关（[`PanelAction::BetaOff`]），别的键一律取消——同移除设备的确认。
//! - 老宿主（没有 `beta_settable`）：两样都没有，入口照旧只看 `available`。

use crossterm::event::KeyCode;

use super::{MobilePanel, MobileState, PanelAction, FIXED_ROWS};

impl MobileState {
    /// 手机入口（`/mobile` 命令、面板）该不该出现：总闸开着，或关着但终端里能开。
    pub fn entry(&self) -> bool {
        self.available || self.beta_settable
    }

    /// 面板该显示「未开启」视图（总闸关着、宿主能开）。
    pub fn gate_off_view(&self) -> bool {
        !self.available && self.beta_settable
    }
}

impl MobilePanel {
    /// 「关闭手机连接（Beta）」那一行：总闸开着且宿主支持时排在设备列表之后，否则没有。
    pub fn beta_row(state: &MobileState) -> Option<usize> {
        (state.available && state.beta_settable).then(|| FIXED_ROWS + state.devices.len())
    }

    /// 光标能到的最后一行。
    pub(super) fn last_row(state: &MobileState) -> usize {
        Self::beta_row(state).unwrap_or(FIXED_ROWS + state.devices.len() - 1)
    }

    /// 总闸关着时的按键：能开就 Enter / 空格开闸，Esc 关面板，其余不理。
    pub(super) fn gate_off_key(code: KeyCode, state: &MobileState) -> PanelAction {
        match code {
            KeyCode::Esc => PanelAction::Close,
            KeyCode::Enter | KeyCode::Char(' ') if state.beta_settable => PanelAction::BetaOn,
            _ => PanelAction::Stay,
        }
    }

    /// 关闸的二次确认：在确认里时返回这一键的结果（Enter / Y 真关，别的键取消），不在确认里返回 `None`。
    pub(super) fn beta_confirm_key(&mut self, code: KeyCode) -> Option<PanelAction> {
        if !std::mem::take(&mut self.confirm_beta_off) {
            return None;
        }
        Some(match code {
            KeyCode::Enter | KeyCode::Char('y' | 'Y') => PanelAction::BetaOff,
            _ => PanelAction::Stay,
        })
    }
}

#[cfg(test)]
#[path = "beta_tests.rs"]
mod tests;
