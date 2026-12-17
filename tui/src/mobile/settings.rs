//! 手机三项设置里放在 `/mobile` 面板上的两项：中转开关、每台手机的「允许此手机调整安全档」。
//! 第三项（安全公钥确认卡）在 [`super::safety_key`]。
//!
//! - 入口只看宿主 `hello.host.capabilities` 里有没有明确列出 `mobile.relay` / `mobile.device_safety`
//!   （[`MobileCaps`]，由 `App` 每次收到手机状态时按 `HostInfo::lists` 写进来）；没有就整项不出现。
//! - 中转：面板顶上一行显示开着没有和连接状态（`mobile.status.relay`，总闸开着时宿主才带），
//!   按 R 切换；从开到关先进二次确认（只有 Enter / Y 真关，别的键取消，同关总闸）。
//! - 安全档：每台手机下面一行显示开着没有、安全公钥登记了没有；光标在设备行上按 S 切换，
//!   从开到关同样先确认（关了宿主顺手作废这台手机登记的安全公钥）。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{MobilePanel, MobileState, PanelAction};
use crate::i18n::{t, tf};
use crate::protocol::host_info::{HostInfo, MOBILE_DEVICE_SAFETY, MOBILE_RELAY, MOBILE_SAFETY_KEY};

/// `mobile.status` 里中转那一项和它的字段。
const RELAY_FIELD: &str = "relay";
const ENABLED_FIELD: &str = "enabled";
const STATE_FIELD: &str = "state";
const CODE_FIELD: &str = "code";
/// 中转的几种状态（宿主 `MobileRelayState`）→ 显示名的语言键；不认识的原样显示。
pub const RELAY_DISABLED: &str = "disabled";
pub const RELAY_ONLINE: &str = "online";
pub const RELAY_CONNECTING: &str = "connecting";
pub const RELAY_BACKOFF: &str = "backoff";
pub const RELAY_REVOKED: &str = "revoked";
pub const RELAY_ERROR: &str = "error";
const RELAY_STATE_LABELS: [(&str, &str); 6] = [
    (RELAY_DISABLED, "tui:mobile.relay.state.disabled"),
    (RELAY_CONNECTING, "tui:mobile.relay.state.connecting"),
    (RELAY_ONLINE, "tui:mobile.relay.state.online"),
    (RELAY_BACKOFF, "tui:mobile.relay.state.backoff"),
    (RELAY_REVOKED, "tui:mobile.relay.state.revoked"),
    (RELAY_ERROR, "tui:mobile.relay.state.error"),
];
/// 带错误码时的写法、开 / 关、`/settings` 那一行。
const STATE_WITH_CODE: &str = "tui:mobile.relay.stateWithCode";
const RELAY_ON: &str = "tui:mobile.relay.on";
const RELAY_OFF: &str = "tui:mobile.relay.off";
const RELAY_SUMMARY: &str = "tui:mobile.relay.summary";
const SETTINGS_LINE: &str = "tui:settings.mobileRelay";
/// 请求参数名。
const PARAM_ENABLED: &str = "enabled";
const PARAM_DEVICE_ID: &str = "device_id";
const PARAM_ALLOWED: &str = "allowed";

/// 宿主明确列出的三项能力；老宿主（没报清单）一律没有。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MobileCaps {
    /// `mobile.relay.set` 与状态里的 `relay`。
    pub relay: bool,
    /// `mobile.devices.safety_set` 与设备上的 `safety_allowed`。
    pub device_safety: bool,
    /// `mobile_safety_key_request` 确认卡与 `mobile.safety_key.decide`。
    pub safety_key: bool,
}

impl MobileCaps {
    pub fn of(host: &HostInfo) -> Self {
        Self {
            relay: host.lists(MOBILE_RELAY),
            device_safety: host.lists(MOBILE_DEVICE_SAFETY),
            safety_key: host.lists(MOBILE_SAFETY_KEY),
        }
    }
}

/// `mobile.status.relay`：`{enabled, state, code?}`（`code` 只在 backoff / error 时有）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Relay {
    pub enabled: bool,
    pub state: String,
    pub code: Option<String>,
}

impl Relay {
    /// 从整份手机状态里取；没有这一项（老宿主、总闸关着）为 `None`。
    pub fn parse(status: &Value) -> Option<Self> {
        let relay = status.get(RELAY_FIELD)?.as_object()?;
        let state = relay
            .get(STATE_FIELD)
            .and_then(Value::as_str)
            .unwrap_or(RELAY_DISABLED)
            .to_owned();
        Some(Self {
            enabled: relay.get(ENABLED_FIELD).and_then(Value::as_bool) == Some(true),
            state,
            code: relay
                .get(CODE_FIELD)
                .and_then(Value::as_str)
                .filter(|c| !c.is_empty())
                .map(str::to_owned),
        })
    }

    /// 连接状态的显示名（带错误码时附上）。
    pub fn state_text(&self) -> String {
        let name = RELAY_STATE_LABELS
            .iter()
            .find(|(raw, _)| *raw == self.state)
            .map_or_else(|| self.state.clone(), |(_, key)| t(key));
        match &self.code {
            Some(code) => tf(STATE_WITH_CODE, &[("state", &name), ("code", code)]),
            None => name,
        }
    }

    /// 「开 · 已连上」。
    pub fn summary(&self) -> String {
        let on = t(if self.enabled { RELAY_ON } else { RELAY_OFF });
        tf(RELAY_SUMMARY, &[("on", &on), ("state", &self.state_text())])
    }
}

/// 等二次确认从开到关的那一项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SettingOff {
    Relay,
    /// 这台手机（`device_id`）不再允许调整安全档。
    Safety(String),
}

/// `mobile.relay.set` 的参数。
pub fn relay_params(enabled: bool) -> Value {
    json!({ PARAM_ENABLED: enabled })
}

/// `mobile.devices.safety_set` 的参数。
pub fn device_safety_params(device_id: &str, allowed: bool) -> Value {
    json!({ PARAM_DEVICE_ID: device_id, PARAM_ALLOWED: allowed })
}

impl MobileState {
    /// 面板顶上的中转一行：宿主列了能力、状态里也带了才有。
    pub fn relay_shown(&self) -> Option<&Relay> {
        self.relay.as_ref().filter(|_| self.caps.relay)
    }

    /// `/settings` 里的只读一行；没有中转这一项时为 `None`。
    pub fn relay_line(&self) -> Option<String> {
        let relay = self.relay_shown()?;
        Some(tf(SETTINGS_LINE, &[("summary", &relay.summary())]))
    }
}

impl MobilePanel {
    /// 中转 / 安全档的按键：在确认里时这一键了结确认；R、S 切换；别的键返回 `None` 照常往下走。
    pub(super) fn settings_key(
        &mut self,
        code: KeyCode,
        state: &MobileState,
    ) -> Option<PanelAction> {
        if let Some(pending) = self.confirm_off.take() {
            return Some(match code {
                KeyCode::Enter | KeyCode::Char('y' | 'Y') => match pending {
                    SettingOff::Relay => PanelAction::Relay(false),
                    SettingOff::Safety(device_id) => PanelAction::DeviceSafety {
                        device_id,
                        allowed: false,
                    },
                },
                _ => PanelAction::Stay,
            });
        }
        match code {
            KeyCode::Char('r' | 'R') => {
                let relay = state.relay_shown()?;
                if !relay.enabled {
                    return Some(PanelAction::Relay(true));
                }
                self.confirm_off = Some(SettingOff::Relay);
                Some(PanelAction::Stay)
            }
            KeyCode::Char('s' | 'S') if state.caps.device_safety => {
                let device = self.device(state)?;
                if !device.safety_allowed {
                    return Some(PanelAction::DeviceSafety {
                        device_id: device.id.clone(),
                        allowed: true,
                    });
                }
                self.confirm_off = Some(SettingOff::Safety(device.id.clone()));
                Some(PanelAction::Stay)
            }
            _ => None,
        }
    }

    /// 状态变了（别处已经关掉、设备被移除、能力没了）时撤掉没意义的确认。
    pub(super) fn clamp_settings(&mut self, state: &MobileState) {
        let keep = match &self.confirm_off {
            None => true,
            Some(SettingOff::Relay) => state.relay_shown().is_some_and(|r| r.enabled),
            Some(SettingOff::Safety(id)) => {
                state.caps.device_safety
                    && state
                        .devices
                        .iter()
                        .any(|d| &d.id == id && d.safety_allowed)
            }
        };
        if !keep {
            self.confirm_off = None;
        }
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
