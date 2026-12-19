//! `/mobile` 面板的接线：面板按键的结果 → 宿主 `mobile.*`；`hello.mobile` / `mobile.status` /
//! `mobile_status` → [`crate::mobile::MobileState`]。
//!
//! 入口（[`crate::mobile::MobileState::entry`]）关着（总闸没开且宿主不支持在终端开、老宿主、没登录）
//! 时命令、面板、状态栏标记全都不出现；面板开着时收到「不可用」直接关掉。总闸关着但宿主能开时
//! 面板留着、只显示「未开启」，开关总闸走 `mobile.beta_set`。
//!
//! 配对确认卡：`mobile_pair_request` → [`crate::mobile::PairPrompt`]，按键先于一切浮层由它认；
//! 决定走 `mobile.pair.decide`（宿主与图形版同一个判定，先回的生效）。
//! 中转、安全档开关与安全公钥确认卡在 [`settings`]。

#[path = "mobile_settings.rs"]
mod settings;

use crossterm::event::{KeyCode, KeyEvent};
use serde_json::{json, Value};

use super::{App, Overlay};
use crate::i18n::{t, tf};
use crate::mobile::{self, MobilePanel, PairPrompt, Pairing, PanelAction, PromptStep, Resolved};
use crate::protocol::methods;

/// 一次配好几台时名字之间的分隔。
const NAME_SEP: &str = ", ";
/// 配对确认的提示。
const PAIR_ALLOWED: &str = "tui:mobile.pairPrompt.allowed";
const PAIR_REJECTED: &str = "tui:mobile.pairPrompt.rejected";
const PAIR_ELSEWHERE: &str = "tui:mobile.pairPrompt.handledElsewhere";
const PAIR_TIMED_OUT: &str = "tui:mobile.pairPrompt.timedOut";
/// 总闸开关后的提示。
const BETA_TURNED_ON: &str = "tui:mobile.beta.turnedOn";
const BETA_TURNED_OFF: &str = "tui:mobile.beta.turnedOff";
/// 参数名。
const PARAM_ENABLED: &str = "enabled";
/// 配对链接已发给终端的剪贴板。
const LINK_COPIED: &str = "tui:mobile.qr.copied";

impl App {
    /// `/mobile`、`/手机`：先拉一次最新状态再开面板。
    pub fn mobile_command(&mut self) {
        if !self.mobile.entry() {
            return self.flash(t("tui:mobile.unavailable"));
        }
        self.refresh_mobile();
        if self.mobile.entry() {
            self.overlay = Some(Overlay::Mobile(MobilePanel::default()));
        } else {
            self.flash(t("tui:mobile.unavailable"));
        }
    }

    /// 重拉 `mobile.status`。老宿主没有这个方法：照旧用 hello 给的（没有就是不可用）。
    pub fn refresh_mobile(&mut self) {
        if let Ok(status) = self.call(methods::MOBILE_STATUS, json!({})) {
            self.set_mobile(&status);
        }
    }

    /// 收到一份宿主状态。配对二维码开着时多出来的设备就是刚配好的：收起二维码并提示。
    pub fn set_mobile(&mut self, data: &Value) {
        self.mobile.caps = mobile::MobileCaps::of(&self.host);
        let added = self.mobile.apply(data);
        mobile::publish_available(self.mobile.entry());
        if !self.mobile.entry() {
            if matches!(self.overlay, Some(Overlay::Mobile(_))) {
                self.overlay = None;
            }
            return;
        }
        let mut paired = false;
        if let Some(Overlay::Mobile(panel)) = self.overlay.as_mut() {
            panel.clamp(&self.mobile);
            if panel.pairing.is_some() && !added.is_empty() {
                panel.pairing = None;
                paired = true;
            }
        }
        if paired {
            let names = added.join(NAME_SEP);
            self.flash(tf("tui:mobile.paired", &[("name", &names)]));
        }
    }

    /// 二维码倒计时在走：主循环每秒重画。
    pub fn mobile_ticking(&self) -> bool {
        match &self.overlay {
            Some(Overlay::Mobile(panel)) => panel.ticking(mobile::now_secs()),
            _ => false,
        }
    }

    /// 面板开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(super) fn mobile_key(&mut self, mut panel: MobilePanel, key: KeyEvent) {
        if self.copy_pairing_link(&panel, key.code) {
            self.overlay = Some(Overlay::Mobile(panel));
            return;
        }
        match panel.key(key.code, &self.mobile) {
            PanelAction::Stay => {}
            PanelAction::Close => return,
            PanelAction::Toggle => self.toggle_mobile(),
            PanelAction::Pair => panel.pairing = self.start_pairing(),
            PanelAction::HidePair => {
                panel.pairing = None;
                self.cancel_pairing();
            }
            PanelAction::Revoke(device_id) => self.revoke_device(&device_id),
            PanelAction::BetaOn => self.set_beta(true),
            PanelAction::BetaOff => self.set_beta(false),
            PanelAction::Relay(enabled) => self.set_relay(enabled),
            PanelAction::DeviceSafety { device_id, allowed } => {
                self.set_device_safety(&device_id, allowed);
            }
        }
        // 调宿主的时候可能收到了状态推送（设备少了、开关关了、总闸变了）。
        if self.mobile.entry() {
            panel.clamp(&self.mobile);
            self.overlay = Some(Overlay::Mobile(panel));
        }
    }

    fn toggle_mobile(&mut self) {
        let enabled = !self.mobile.enabled;
        match self.call(methods::MOBILE_SET_ENABLED, json!({ "enabled": enabled })) {
            Ok(status) => {
                self.set_mobile(&status);
                self.flash(t(if enabled {
                    "tui:mobile.switchedOn"
                } else {
                    "tui:mobile.switchedOff"
                }));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 开关「手机连接（Beta）」总闸。宿主回的就是新状态：开了面板换成开关 / 添加手机，关了退回「未开启」。
    fn set_beta(&mut self, enabled: bool) {
        match self.call(methods::MOBILE_BETA_SET, json!({ PARAM_ENABLED: enabled })) {
            Ok(status) => {
                self.set_mobile(&status);
                self.flash(t(if enabled {
                    BETA_TURNED_ON
                } else {
                    BETA_TURNED_OFF
                }));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 出码（宿主顺手打开「允许手机连接」）。坏结果当失败。
    fn start_pairing(&mut self) -> Option<Pairing> {
        let pairing = match self.call(methods::MOBILE_PAIR_START, json!({})) {
            Ok(data) => Pairing::parse(&data),
            Err(error) => {
                self.flash(error.to_string());
                return None;
            }
        };
        if pairing.is_none() {
            self.flash(t("tui:mobile.error.qrFailed"));
        }
        // 出码会把开关打开、起监听：同步一下开关那一行。
        self.refresh_mobile();
        pairing
    }

    /// 二维码开着、终端认 OSC 52 时按 `c`：把配对链接发给终端的剪贴板（SSH 进来时就是手边那台
    /// 电脑），再转到手机上打开。返回键有没有被吃掉。
    fn copy_pairing_link(&mut self, panel: &MobilePanel, code: KeyCode) -> bool {
        let hit = match code {
            KeyCode::Char(c) => mobile::COPY_LINK_KEY.eq_ignore_ascii_case(&c.to_string()),
            _ => false,
        };
        let Some(pairing) = panel.pairing.as_ref().filter(|_| hit && self.osc_ok()) else {
            return false;
        };
        let Some(term) = self.term.as_mut() else {
            return true;
        };
        match crate::term::clipboard::copy(term.backend_mut(), &pairing.uri) {
            Ok(()) => self.flash(t(LINK_COPIED)),
            Err(error) => self.flash(error.to_string()),
        }
        true
    }

    /// 收起二维码：宿主作废令牌（没有已配对设备就连监听一起停）。失败无妨，不提示。
    fn cancel_pairing(&mut self) {
        let _ = self.call(methods::MOBILE_PAIR_CANCEL, json!({}));
    }

    fn revoke_device(&mut self, device_id: &str) {
        let name = self
            .mobile
            .devices
            .iter()
            .find(|d| d.id == device_id)
            .map(|d| d.name.clone())
            .unwrap_or_default();
        match self.call(
            methods::MOBILE_DEVICES_REVOKE,
            json!({ "device_id": device_id }),
        ) {
            Ok(_) => {
                self.refresh_mobile();
                self.flash(tf("tui:mobile.revoked", &[("name", &name)]));
            }
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 宿主转来一张配对请求：能力位开着才弹卡（生产开关关着时桥本来就不转）。
    pub(super) fn on_pair_request(&mut self, data: &Value) {
        self.mobile.open_prompt(data, mobile::now_ms());
    }

    /// 配对请求了结了：本端卡片还开着说明是别处回的（或超时），收起并提示。
    pub(super) fn on_pair_resolved(&mut self, data: &Value) {
        match self.mobile.resolve_prompt(data) {
            Resolved::Ignore => {}
            Resolved::Elsewhere => self.flash(t(PAIR_ELSEWHERE)),
            Resolved::TimedOut => self.flash(t(PAIR_TIMED_OUT)),
        }
    }

    /// 确认卡开着时先由它认键（优先于浮层与审批卡）；配对卡之后是安全公钥卡。返回 true 表示键被吃掉。
    pub(super) fn pair_prompt_key(&mut self, key: KeyEvent) -> bool {
        let Some(step) = self.mobile.prompt_key(key.code, mobile::now_ms()) else {
            return self.safety_key_press(key);
        };
        match step {
            PromptStep::Swallowed => {}
            PromptStep::Expired => self.flash(t(PAIR_TIMED_OUT)),
            PromptStep::Decide { prompt, allow } => self.decide_pairing(&prompt, allow),
        }
        true
    }

    /// 送出决定。宿主回 `resolved: false` 说明别处先回了或已超时。
    fn decide_pairing(&mut self, prompt: &PairPrompt, allow: bool) {
        let params = json!({ "request_id": prompt.request_id, "allow": allow });
        match self.call(methods::MOBILE_PAIR_DECIDE, params) {
            Ok(data) if data.get("resolved").and_then(Value::as_bool) == Some(true) => {
                self.flash(if allow {
                    tf(PAIR_ALLOWED, &[("name", &prompt.name)])
                } else {
                    t(PAIR_REJECTED)
                });
            }
            Ok(_) if prompt.expired(mobile::now_ms()) => self.flash(t(PAIR_TIMED_OUT)),
            Ok(_) => self.flash(t(PAIR_ELSEWHERE)),
            Err(error) => self.flash(error.to_string()),
        }
    }

    /// 排醒来时间前看一眼：到点就收卡（按拒绝处理，安全公钥卡一起看）。还开着返回 true（每秒重画倒计时）。
    pub(super) fn pair_prompt_tick(&mut self) -> bool {
        if self.mobile.expire_prompt(mobile::now_ms()) {
            self.flash(t(PAIR_TIMED_OUT));
            self.dirty = true;
        }
        let safety_key = self.safety_key_tick();
        self.mobile.prompt.is_some() || safety_key
    }

    /// 浮层被强行关掉（Ctrl+C）：手机面板正开着二维码就让宿主一起作废，授权进行中就让宿主取消。
    pub(super) fn drop_overlay(&mut self, overlay: Overlay) {
        match overlay {
            Overlay::Mobile(panel) if panel.pairing.is_some() => self.cancel_pairing(),
            Overlay::OAuth(panel) => self.oauth_cancel(&panel),
            Overlay::Connect(panel) => self.connect_drop(panel),
            _ => {}
        }
    }
}
