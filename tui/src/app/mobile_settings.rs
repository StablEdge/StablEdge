//! 手机三项设置的接线（从 `app/mobile.rs` 拆出）：
//!
//! - 面板上的中转开关 → `mobile.relay.set {enabled}`，回的就是新的手机状态；
//! - 每台手机的安全档开关 → `mobile.devices.safety_set {device_id, allowed}`，之后重拉状态；
//! - 安全公钥确认卡：`mobile_safety_key_request` 排队弹卡，决定走 `mobile.safety_key.decide`，
//!   `mobile_safety_key_resolved` / 超时 / decide 回 `resolved: false` 都收卡，并在对话记录里写一行结果。
//!
//! 能力位（`mobile.relay` / `mobile.device_safety` / `mobile.safety_key`）在 [`App::set_mobile`]
//! 里按宿主清单写进 [`crate::mobile::MobileState::caps`]；没列的入口不出现。指纹只上卡片，不进日志、不进对话记录。

use crossterm::event::KeyEvent;
use serde_json::Value;

use super::App;
use crate::i18n::{t, tf};
use crate::mobile::{
    self, decide_end, decide_params, device_safety_params, relay_params, SafetyEnd,
    SafetyKeyPrompt, SafetyStep,
};
use crate::msg::RemoteError;
use crate::protocol::methods;

/// 开关之后的提示（面板占着对话区，提示走提示行）。
const RELAY_TURNED_ON: &str = "tui:mobile.relay.turnedOn";
const RELAY_TURNED_OFF: &str = "tui:mobile.relay.turnedOff";
const SAFETY_TURNED_ON: &str = "tui:mobile.safety.turnedOn";
const SAFETY_TURNED_OFF: &str = "tui:mobile.safety.turnedOff";
/// 安全公钥卡收场时写进对话记录的一行。
const KEY_ALLOWED: &str = "tui:mobile.safetyKey.allowed";
const KEY_REJECTED: &str = "tui:mobile.safetyKey.rejected";
const KEY_ALLOWED_ELSEWHERE: &str = "tui:mobile.safetyKey.allowedElsewhere";
const KEY_REJECTED_ELSEWHERE: &str = "tui:mobile.safetyKey.rejectedElsewhere";
const KEY_ELSEWHERE: &str = "tui:mobile.safetyKey.handledElsewhere";
const KEY_TIMED_OUT: &str = "tui:mobile.safetyKey.timedOut";
const KEY_FAILED: &str = "tui:mobile.safetyKey.failed";

impl App {
    /// 开关中转。宿主回的就是新状态（带 `relay`）。
    pub(super) fn set_relay(&mut self, enabled: bool) {
        match self.call(methods::MOBILE_RELAY_SET, relay_params(enabled)) {
            Ok(status) => {
                self.set_mobile(&status);
                self.flash(t(if enabled {
                    RELAY_TURNED_ON
                } else {
                    RELAY_TURNED_OFF
                }));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 开关一台手机的「允许此手机调整安全档」；关的时候宿主顺手作废它登记的安全公钥。
    pub(super) fn set_device_safety(&mut self, device_id: &str, allowed: bool) {
        let name = self
            .mobile
            .devices
            .iter()
            .find(|d| d.id == device_id)
            .map(|d| d.name.clone())
            .unwrap_or_default();
        let params = device_safety_params(device_id, allowed);
        match self.call(methods::MOBILE_DEVICES_SAFETY_SET, params) {
            Ok(_) => {
                self.refresh_mobile();
                let key = if allowed {
                    SAFETY_TURNED_ON
                } else {
                    SAFETY_TURNED_OFF
                };
                self.flash(tf(key, &[("name", &name)]));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 宿主转来一张安全公钥请求：能力列了、总闸开着才排进队列。
    pub(in crate::app) fn on_safety_key_request(&mut self, data: &Value) {
        if self.mobile.open_safety_key(data, mobile::now_ms()) {
            self.dirty = true;
        }
    }

    /// 宿主说某张请求了结了：本机还没回过（还在队列里）就收起并写一行。
    pub(in crate::app) fn on_safety_key_resolved(&mut self, data: &Value) {
        if let Some((prompt, end)) = self.mobile.resolve_safety_key(data, mobile::now_ms()) {
            self.safety_key_line(&prompt, &end);
            self.dirty = true;
        }
    }

    /// 配对卡不在时由安全公钥卡认键。返回 true 表示键被吃掉。
    pub(super) fn safety_key_press(&mut self, key: KeyEvent) -> bool {
        let Some(step) = self.mobile.safety_key_press(key.code, mobile::now_ms()) else {
            return false;
        };
        match step {
            SafetyStep::Swallowed => {}
            SafetyStep::Expired(prompt) => self.safety_key_line(&prompt, &SafetyEnd::TimedOut),
            SafetyStep::Decide { prompt, allow } => {
                let result = self.call(
                    methods::MOBILE_SAFETY_KEY_DECIDE,
                    decide_params(&prompt.request_id, allow),
                );
                self.finish_safety_decide(&prompt, allow, result);
            }
        }
        true
    }

    /// 送出决定之后：卡片已经收了，按宿主的回答写一行（`resolved: false` 是别处先回了或已超时）。
    pub(in crate::app) fn finish_safety_decide(
        &mut self,
        prompt: &SafetyKeyPrompt,
        allow: bool,
        result: Result<Value, RemoteError>,
    ) {
        match result {
            Ok(data) => {
                let end = decide_end(&data, allow, prompt.expired(mobile::now_ms()));
                self.safety_key_line(prompt, &end);
            }
            Err(error) => {
                let message = error.to_string();
                self.warn(tf(
                    KEY_FAILED,
                    &[("name", prompt.label()), ("error", &message)],
                ));
            }
        }
    }

    /// 排醒来时间前看一眼：到点的请求收起（按拒绝处理）。还有卡开着返回 true（每秒重画倒计时）。
    pub(super) fn safety_key_tick(&mut self) -> bool {
        let gone = self.mobile.expire_safety_keys(mobile::now_ms());
        for prompt in &gone {
            self.safety_key_line(prompt, &SafetyEnd::TimedOut);
        }
        if !gone.is_empty() {
            self.dirty = true;
        }
        self.mobile.safety_key().is_some()
    }

    /// 一张卡收场时写进对话记录的一行（只有设备名，不带指纹）。
    fn safety_key_line(&mut self, prompt: &SafetyKeyPrompt, end: &SafetyEnd) {
        let (key, warn) = match end {
            SafetyEnd::Allowed => (KEY_ALLOWED, false),
            SafetyEnd::Rejected => (KEY_REJECTED, false),
            SafetyEnd::AllowedElsewhere => (KEY_ALLOWED_ELSEWHERE, false),
            SafetyEnd::RejectedElsewhere => (KEY_REJECTED_ELSEWHERE, false),
            SafetyEnd::Elsewhere => (KEY_ELSEWHERE, false),
            SafetyEnd::TimedOut => (KEY_TIMED_OUT, true),
        };
        let text = tf(key, &[("name", prompt.label())]);
        if warn {
            self.warn(text);
        } else {
            self.notice(text);
        }
    }
}

#[cfg(test)]
#[path = "mobile_settings_tests.rs"]
mod tests;
