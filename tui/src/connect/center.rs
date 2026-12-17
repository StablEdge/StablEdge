//! 连接中心：两页。
//! - 总览：`connect.overview` 的各平台（类别、是否可用、已连身份、绑定数）；
//! - 渠道：连接器启停、各账号（启停、`r` 重新扫码、`D` 删除前确认）、待审对象（Enter 放行、`i` 忽略）、
//!   「+ 新建账号」（打开 [`super::wizard`]）。
//!
//! 底部一行提示任务同步在 `/sync`（这里不做）。线上形状在 [`super::channels`]。

use crossterm::event::{KeyCode, KeyEvent};

use super::channels::{Account, Channels, Peer, Platform};
use super::step;
use super::wizard::{Wizard, WizardAction};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Tab {
    #[default]
    Overview,
    Channels,
}

/// 渠道页上能停光标的行。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelRow {
    Connector,
    Account(usize),
    Peer(usize),
    CreateNew,
}

/// 不派生 `Debug`：向导的动作里带着凭据缓冲。
pub enum CenterAction {
    Stay,
    Close,
    /// 切到渠道页且还没拉过：拉 `channel.list` 和待审。
    LoadChannels,
    ConnectorStart,
    ConnectorStop,
    SetEnabled {
        provider: String,
        account_id: String,
        enabled: bool,
    },
    Delete {
        provider: String,
        account_id: String,
    },
    Approve {
        account_id: String,
        peer_id: String,
    },
    Ignore {
        account_id: String,
        peer_id: String,
    },
    /// 在这个账号上重新扫码。
    Rescan {
        provider: String,
        account_id: String,
    },
    /// 打开新建账号向导。
    OpenWizard,
    Wizard(WizardAction),
}

#[derive(Default)]
pub struct Center {
    pub tab: Tab,
    pub overview: Vec<Platform>,
    /// 总览没拉到（出错）：显示这句话。
    pub overview_error: Option<String>,
    pub channels: Option<Channels>,
    pub peers: Vec<Peer>,
    pub cursor: usize,
    /// 等确认删除的账号（provider, account_id）。
    pub confirm_delete: Option<(String, String)>,
    pub wizard: Option<Wizard>,
}

impl Center {
    pub fn rows(&self) -> Vec<ChannelRow> {
        let Some(channels) = &self.channels else {
            return Vec::new();
        };
        let mut rows = vec![ChannelRow::Connector];
        rows.extend((0..channels.accounts.len()).map(ChannelRow::Account));
        rows.extend((0..self.peers.len()).map(ChannelRow::Peer));
        rows.push(ChannelRow::CreateNew);
        rows
    }

    pub fn row(&self) -> Option<ChannelRow> {
        self.rows().get(self.cursor).copied()
    }

    pub fn account(&self, i: usize) -> Option<&Account> {
        self.channels.as_ref()?.accounts.get(i)
    }

    /// 宿主回了新的渠道视图：换掉，光标和删除确认按新列表收回。
    pub fn set_channels(&mut self, channels: Channels) {
        if let Some((provider, id)) = &self.confirm_delete {
            let still = channels
                .accounts
                .iter()
                .any(|a| &a.provider == provider && &a.id == id);
            if !still {
                self.confirm_delete = None;
            }
        }
        self.channels = Some(channels);
        self.clamp();
    }

    pub fn set_peers(&mut self, peers: Vec<Peer>) {
        self.peers = peers;
        self.clamp();
    }

    fn clamp(&mut self) {
        self.cursor = self.cursor.min(self.rows().len().saturating_sub(1));
    }

    pub fn key(&mut self, key: KeyEvent) -> CenterAction {
        if let Some(wizard) = &mut self.wizard {
            return CenterAction::Wizard(wizard.key(key));
        }
        if let Some((provider, account_id)) = self.confirm_delete.take() {
            return match key.code {
                KeyCode::Enter | KeyCode::Char('y' | 'Y') => CenterAction::Delete {
                    provider,
                    account_id,
                },
                _ => CenterAction::Stay,
            };
        }
        match key.code {
            KeyCode::Esc => return CenterAction::Close,
            KeyCode::Tab | KeyCode::Left | KeyCode::Right => return self.switch_tab(),
            _ if self.tab == Tab::Overview => {}
            KeyCode::Up | KeyCode::Down => {
                let len = self.rows().len();
                step(&mut self.cursor, key.code, len);
            }
            KeyCode::Enter | KeyCode::Char(' ') => return self.activate(),
            KeyCode::Char('r' | 'R') => return self.rescan(),
            KeyCode::Delete | KeyCode::Char('d' | 'D') => {
                if let Some(ChannelRow::Account(i)) = self.row() {
                    self.confirm_delete =
                        self.account(i).map(|a| (a.provider.clone(), a.id.clone()));
                }
            }
            KeyCode::Char('i' | 'I') => {
                if let Some(ChannelRow::Peer(i)) = self.row() {
                    let peer = &self.peers[i];
                    return CenterAction::Ignore {
                        account_id: peer.account_id.clone(),
                        peer_id: peer.peer_id.clone(),
                    };
                }
            }
            _ => {}
        }
        CenterAction::Stay
    }

    fn switch_tab(&mut self) -> CenterAction {
        self.tab = match self.tab {
            Tab::Overview => Tab::Channels,
            Tab::Channels => Tab::Overview,
        };
        if self.tab == Tab::Channels && self.channels.is_none() {
            CenterAction::LoadChannels
        } else {
            CenterAction::Stay
        }
    }

    /// 只有能扫码的账号才能重新扫码。
    fn rescan(&self) -> CenterAction {
        let Some(ChannelRow::Account(i)) = self.row() else {
            return CenterAction::Stay;
        };
        match self.account(i).filter(|a| a.qr_login) {
            Some(a) => CenterAction::Rescan {
                provider: a.provider.clone(),
                account_id: a.id.clone(),
            },
            None => CenterAction::Stay,
        }
    }

    fn activate(&self) -> CenterAction {
        match self.row() {
            Some(ChannelRow::Connector) => match &self.channels {
                Some(c) if c.connector.running => CenterAction::ConnectorStop,
                _ => CenterAction::ConnectorStart,
            },
            Some(ChannelRow::Account(i)) => match self.account(i) {
                Some(a) => CenterAction::SetEnabled {
                    provider: a.provider.clone(),
                    account_id: a.id.clone(),
                    enabled: !a.enabled,
                },
                None => CenterAction::Stay,
            },
            Some(ChannelRow::Peer(i)) => {
                let peer = &self.peers[i];
                CenterAction::Approve {
                    account_id: peer.account_id.clone(),
                    peer_id: peer.peer_id.clone(),
                }
            }
            Some(ChannelRow::CreateNew) => CenterAction::OpenWizard,
            None => CenterAction::Stay,
        }
    }
}
