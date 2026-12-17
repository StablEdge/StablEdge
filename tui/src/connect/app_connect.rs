//! 连接中心的接线：面板按键 → 宿主 `connect.*` / `channel.*`；`Overlay::Connect` 的分派、粘贴、
//! 强行关闭（Ctrl+C）和扫码轮询的异步回包。
//!
//! 扫码轮询（`channel.login.poll`）宿主每轮最多挂约 35 秒、还占着扫码会话，不能用同步的
//! `App::call`（会卡住界面），也不能截短（下一轮会和还挂着的那轮抢会话）：用 `Bridge::request`
//! 发出去记下请求号，主循环 `on_reply` 先问 [`App::connect_owns`]，回包到了再发下一轮。
//! 作废扫码（`channel.login.cancel`）同理异步发、不等回包。换账号时 `drop_account_session`
//! 直接收起浮层，宿主那次扫码到点自己作废。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::app_plugins::UNSUPPORTED;
use super::center::{Center, CenterAction, Tab};
use super::channels::{parse_overview, parse_peers, Channels, Connector};
use super::wizard::Wizard;
use super::ConnectOverlay;
use crate::app::{App, Overlay};
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::connect::{caps, methods, params, PERMISSIONS};

const QR_FAILED: &str = "tui:mobile.error.qrFailed";
const NOT_CONNECTED: &str = "tui:common.notConnected";
const CREATED: &str = "tui:connect.wizard.created";
const REAUTHED: &str = "tui:connect.wizard.reauthed";
const DELETED: &str = "tui:connect.channel.deleted";
const NO_PROVIDERS: &str = "tui:connect.wizard.noProviders";

impl App {
    pub(super) fn set_connect(&mut self, panel: ConnectOverlay) {
        self.overlay = Some(Overlay::Connect(Box::new(panel)));
    }

    /// 打开连接中心（`/connect`、`/connect channels`）。
    pub fn connect_center_open(&mut self, tab: Tab) {
        if !self.host.lists(caps::CONNECT_OVERVIEW) && !self.host.lists(caps::CHANNEL_MANAGE) {
            return self.flash(t(UNSUPPORTED));
        }
        let mut center = Center {
            tab,
            ..Center::default()
        };
        self.load_overview(&mut center);
        if tab == Tab::Channels {
            self.load_channels(&mut center);
        }
        self.set_connect(ConnectOverlay::Center(center));
    }

    fn load_overview(&mut self, center: &mut Center) {
        if !self.host.lists(caps::CONNECT_OVERVIEW) {
            center.overview_error = Some(t(UNSUPPORTED));
            return;
        }
        match self.call(methods::CONNECT_OVERVIEW, json!({})) {
            Ok(v) => {
                center.overview = parse_overview(&v);
                center.overview_error = None;
            }
            Err(error) => center.overview_error = Some(error.to_string()),
        }
    }

    fn load_channels(&mut self, center: &mut Center) {
        if !self.host.lists(caps::CHANNEL_MANAGE) {
            return self.flash(t(UNSUPPORTED));
        }
        match self.call(methods::CHANNEL_LIST, json!({})) {
            Ok(v) => center.set_channels(Channels::parse(&v)),
            Err(error) => return self.flash(error.to_string()),
        }
        if let Ok(v) = self.call(methods::CHANNEL_PEERS_PENDING, json!({})) {
            center.set_peers(parse_peers(&v));
        }
    }

    /// `Overlay::Connect` 开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(crate) fn connect_key(&mut self, panel: Box<ConnectOverlay>, key: KeyEvent) {
        match *panel {
            ConnectOverlay::Plugins(panel) => self.plugin_manage_key(panel, key),
            ConnectOverlay::Install(panel) => self.plugin_install_key(panel, key),
            ConnectOverlay::Center(center) => self.center_key(center, key),
        }
    }

    /// 粘贴：开着连接类浮层时一律归它（有输入行就落进去，没有也吞掉）。
    pub(crate) fn connect_paste(&mut self, pasted: &str) -> bool {
        let Some(Overlay::Connect(panel)) = self.overlay.as_mut() else {
            return false;
        };
        match &mut **panel {
            ConnectOverlay::Plugins(panel) => panel.paste(pasted),
            ConnectOverlay::Center(center) => {
                if let Some(wizard) = &mut center.wizard {
                    wizard.paste(pasted);
                }
            }
            ConnectOverlay::Install(_) => {}
        }
        true
    }

    /// 浮层被强行关掉（Ctrl+C）：扫码中就让宿主作废这次扫码。
    pub(crate) fn connect_drop(&mut self, panel: Box<ConnectOverlay>) {
        if let ConnectOverlay::Center(center) = *panel {
            if let Some(wizard) = &center.wizard {
                self.cancel_scan(wizard);
            }
        }
    }

    fn center_key(&mut self, mut center: Center, key: KeyEvent) {
        match center.key(key) {
            CenterAction::Stay => {}
            CenterAction::Close => return,
            CenterAction::LoadChannels => self.load_channels(&mut center),
            CenterAction::ConnectorStart => {
                self.connector(&mut center, methods::CHANNEL_CONNECTOR_START)
            }
            CenterAction::ConnectorStop => {
                self.connector(&mut center, methods::CHANNEL_CONNECTOR_STOP)
            }
            CenterAction::SetEnabled {
                provider,
                account_id,
                enabled,
            } => {
                let params = json!({
                    params::PROVIDER: provider,
                    params::ACCOUNT_ID: account_id,
                    params::ENABLED: enabled,
                });
                let result = self.call(methods::CHANNEL_ACCOUNT_SET_ENABLED, params);
                self.channels_result(&mut center, result, None);
            }
            CenterAction::Delete {
                provider,
                account_id,
            } => {
                let params = json!({
                    params::PROVIDER: provider,
                    params::ACCOUNT_ID: account_id,
                    params::CONFIRM: true,
                });
                let result = self.call(methods::CHANNEL_ACCOUNT_DELETE, params);
                self.channels_result(&mut center, result, Some(DELETED));
            }
            CenterAction::Approve {
                account_id,
                peer_id,
            } => self.peer_write(
                &mut center,
                methods::CHANNEL_PEERS_APPROVE,
                &account_id,
                &peer_id,
            ),
            CenterAction::Ignore {
                account_id,
                peer_id,
            } => self.peer_write(
                &mut center,
                methods::CHANNEL_PEERS_IGNORE,
                &account_id,
                &peer_id,
            ),
            CenterAction::Rescan {
                provider,
                account_id,
            } => {
                let mut wizard = self.new_wizard(&center);
                let permission = PERMISSIONS[0];
                self.start_qr(&mut wizard, provider, Some(account_id), None, permission);
                match (wizard.scan().is_some(), wizard.error.take()) {
                    (true, _) => center.wizard = Some(wizard),
                    (false, Some(error)) => self.flash(error),
                    (false, None) => {}
                }
            }
            CenterAction::OpenWizard => {
                let wizard = self.new_wizard(&center);
                if wizard.providers.is_empty() {
                    self.flash(t(NO_PROVIDERS));
                } else {
                    center.wizard = Some(wizard);
                }
            }
            CenterAction::Wizard(action) => self.wizard_action(&mut center, action),
        }
        self.set_connect(ConnectOverlay::Center(center));
    }

    fn new_wizard(&self, center: &Center) -> Wizard {
        let providers = center
            .channels
            .as_ref()
            .map(|c| c.providers.clone())
            .unwrap_or_default();
        Wizard::new(providers, self.model.clone().unwrap_or_default())
    }

    fn connector(&mut self, center: &mut Center, method: &str) {
        match self.call(method, json!({})) {
            Ok(v) => {
                if let Some(channels) = &mut center.channels {
                    channels.connector =
                        Connector::parse(v.get("connector").unwrap_or(&Value::Null));
                }
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 写操作回的是整份渠道视图：换掉重画；`done` 是成功后的提示。
    fn channels_result(
        &mut self,
        center: &mut Center,
        result: Result<Value, RemoteError>,
        done: Option<&str>,
    ) {
        match result {
            Ok(v) => {
                center.set_channels(Channels::parse(&v));
                if let Some(key) = done {
                    self.flash(t(key));
                }
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    fn peer_write(&mut self, center: &mut Center, method: &str, account_id: &str, peer_id: &str) {
        let params = json!({ params::ACCOUNT_ID: account_id, params::PEER_ID: peer_id });
        match self.call(method, params) {
            Ok(v) => center.set_peers(parse_peers(&v)),
            Err(error) => self.flash(error.to_string()),
        }
    }
}

/// 向导的动作在 `app_connect_wizard.rs`（扫码、轮询、建号）。
#[path = "app_connect_wizard.rs"]
mod wizard_flow;
