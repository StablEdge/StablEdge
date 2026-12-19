//! 手机随行（终端版）：宿主 `mobile.*` 的客户端状态、面板状态机与二维码有效期。
//!
//! 入口看宿主给的能力位 `hello.mobile.available`（就是图形版「手机连接（Beta）」总闸）
//! 与 `beta_settable`（宿主支持 `mobile.beta_set`，终端里能开关总闸，见 [`beta`]）：两个都没有时
//! `/mobile` 命令、面板、状态栏标记全部不出现（[`GROUP`]、[`MobileState::marker`]）；
//! 总闸关着但能开时面板只显示「未开启」和开启按键。

use std::sync::atomic::{AtomicBool, Ordering};

mod beta;
mod command;
mod prompt;
mod safety_key;
mod settings;
pub use command::GROUP;
pub use prompt::{now_ms, PairPrompt, PromptStep, Resolved};
pub use safety_key::{
    decide_end, decide_params, SafetyEnd, SafetyKeyPrompt, SafetyKeys, SafetyStep,
};
pub use settings::{
    device_safety_params, relay_params, MobileCaps, Relay, SettingOff, RELAY_BACKOFF,
    RELAY_CONNECTING, RELAY_DISABLED, RELAY_ONLINE,
};

use crossterm::event::KeyCode;
use serde_json::Value;

/// 命令名（`commands::COMMANDS` 里同名一项）。
pub const COMMAND: &str = "mobile";
/// 本地语言的命令别名（中文 `/手机`）存成语言键，不在代码里写死。
pub const ALIAS_KEY: &str = "tui:mobile.command.alias";
/// 有效期比这还远就当「一直有效」：宿主的配对码实际不过期，图形版也只写「二维码一直有效」。
pub const NO_EXPIRY_AFTER_SECS: i64 = 24 * 60 * 60;
/// 面板固定的两行（开关、添加手机），之后每台设备一行。
pub const ROW_SWITCH: usize = 0;
pub const ROW_PAIR: usize = 1;
const FIXED_ROWS: usize = 2;
/// 二维码开着时把配对链接放进剪贴板（OSC 52，`App` 里接线）的键。
pub const COPY_LINK_KEY: &str = "c";
/// 能力位字段（宿主 `tui_bridge::mobile::BETA_SETTABLE_FIELD`）。
const BETA_SETTABLE: &str = "beta_settable";

/// 命令表 / 帮助 / 「/」浮层读的能力位（它们拿不到 `App`）；只由 `App` 收到状态时写。
static AVAILABLE: AtomicBool = AtomicBool::new(false);

pub fn available() -> bool {
    AVAILABLE.load(Ordering::Relaxed)
}

pub fn publish_available(available: bool) {
    AVAILABLE.store(available, Ordering::Relaxed);
}

/// 现在的 Unix 秒。
pub fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

pub struct Device {
    pub id: String,
    pub name: String,
    pub model: String,
    pub os: String,
    /// Unix 秒。
    pub last_seen_at: i64,
    pub online: bool,
    /// 允许这台手机调整安全档 / 它登记了安全公钥（宿主列了 `mobile.device_safety` 才显示）。
    pub safety_allowed: bool,
    pub safety_key_registered: bool,
}

#[derive(Default)]
pub struct MobileState {
    pub available: bool,
    /// 宿主支持 `mobile.beta_set`（总闸开关着都会声明；老宿主没有）。
    pub beta_settable: bool,
    pub enabled: bool,
    pub listening: bool,
    pub devices: Vec<Device>,
    /// 等本机确认的配对请求（`mobile_pair_request`）。
    pub prompt: Option<PairPrompt>,
    /// 手机三项设置：宿主列出的能力（`App` 写）、中转状态、排队的安全公钥请求。
    pub caps: MobileCaps,
    pub relay: Option<Relay>,
    pub safety_keys: SafetyKeys,
}

impl MobileState {
    /// 用宿主给的状态（`hello.mobile`、`mobile.status`、`mobile_status`）整份替换；
    /// 返回这次新出现的设备名（配对刚完成）。老宿主没有这一项（`null`）按不可用。
    pub fn apply(&mut self, data: &Value) -> Vec<String> {
        let available = data.get("available").and_then(Value::as_bool) == Some(true);
        let devices: Vec<Device> = if available {
            data.get("devices")
                .and_then(Value::as_array)
                .map(|rows| rows.iter().map(device_of).collect())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let added = devices
            .iter()
            .filter(|d| !self.devices.iter().any(|old| old.id == d.id))
            .map(|d| d.name.clone())
            .collect();
        let flag = |key: &str| available && data.get(key).and_then(Value::as_bool) == Some(true);
        self.enabled = flag("enabled");
        self.listening = flag("listening");
        self.available = available;
        self.beta_settable = data.get(BETA_SETTABLE).and_then(Value::as_bool) == Some(true);
        self.devices = devices;
        self.relay = Relay::parse(data).filter(|_| available);
        // 生产开关关了：确认卡一起收起（宿主关闸时把待确认的配对按拒绝了结）。
        if !available {
            self.prompt = None;
            self.safety_keys.clear();
        }
        added
    }

    pub fn online(&self) -> usize {
        self.devices.iter().filter(|d| d.online).count()
    }

    /// 状态栏标记：能力位开着且有手机在线时给在线台数，否则不显示。
    pub fn marker(&self) -> Option<usize> {
        let online = self.online();
        (self.available && online > 0).then_some(online)
    }
}

fn device_of(row: &Value) -> Device {
    Device {
        id: text(row, "device_id"),
        name: text(row, "name"),
        model: text(row, "model"),
        os: text(row, "os"),
        last_seen_at: row.get("last_seen_at").and_then(Value::as_i64).unwrap_or(0),
        online: row.get("online").and_then(Value::as_bool) == Some(true),
        safety_allowed: row.get("safety_allowed").and_then(Value::as_bool) == Some(true),
        safety_key_registered: row.get("safety_key_registered").and_then(Value::as_bool)
            == Some(true),
    }
}

/// `mobile.pair.start` 的结果。
pub struct Pairing {
    pub uri: String,
    /// 不含静区的模块矩阵（行优先，`true` 为深色），正方形。
    pub modules: Vec<Vec<bool>>,
    /// Unix 秒。
    pub expires_at: i64,
    pub hosts: Vec<String>,
    pub port: u16,
    pub relay_url: Option<String>,
}

impl Pairing {
    /// 矩阵不是非空正方形就当坏结果。
    pub fn parse(v: &Value) -> Option<Self> {
        let modules: Vec<Vec<bool>> = v
            .get("modules")?
            .as_array()?
            .iter()
            .map(|row| {
                row.as_array()
                    .map(|cells| cells.iter().map(|c| c.as_bool() == Some(true)).collect())
            })
            .collect::<Option<_>>()?;
        let side = modules.len();
        if side == 0 || modules.iter().any(|row: &Vec<bool>| row.len() != side) {
            return None;
        }
        Some(Self {
            uri: text(v, "uri"),
            modules,
            expires_at: v.get("expires_at").and_then(Value::as_i64).unwrap_or(0),
            hosts: v
                .get("hosts")
                .and_then(Value::as_array)
                .map(|h| {
                    h.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
            port: v
                .get("port")
                .and_then(Value::as_u64)
                .and_then(|p| u16::try_from(p).ok())
                .unwrap_or(0),
            relay_url: v
                .get("relay_url")
                .and_then(Value::as_str)
                .filter(|u| !u.is_empty())
                .map(str::to_owned),
        })
    }
}

/// 二维码还能用多久。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Expiry {
    /// 远到不必倒计时（显示「二维码一直有效」）。
    Never,
    /// 还剩这么多秒（显示倒计时）。
    Left(u64),
    /// 过期了：提示按 r 重新生成。
    Expired,
}

pub fn expiry(expires_at: i64, now: i64) -> Expiry {
    let left = expires_at.saturating_sub(now);
    if left <= 0 {
        Expiry::Expired
    } else if left > NO_EXPIRY_AFTER_SECS {
        Expiry::Never
    } else {
        Expiry::Left(left.unsigned_abs())
    }
}

/// `/mobile` 面板。
#[derive(Default)]
pub struct MobilePanel {
    pub cursor: usize,
    /// 等二次确认移除的设备 id。
    pub confirm: Option<String>,
    /// 正在显示的二维码。
    pub pairing: Option<Pairing>,
    /// 等二次确认关闭「手机连接（Beta）」总闸。
    pub confirm_beta_off: bool,
    /// 等二次确认关掉中转 / 某台手机的安全档（[`settings`]）。
    pub confirm_off: Option<SettingOff>,
    /// 配对链接上一帧画在哪（画完由主循环补写 OSC 8）。
    pub links: Vec<crate::term::hyperlink::Link>,
}

/// 面板按键的结果，由 `App` 去调宿主。
#[derive(Debug, PartialEq, Eq)]
pub enum PanelAction {
    Stay,
    Close,
    /// 翻转「允许手机连接」。
    Toggle,
    /// 出码（或重新出码）。
    Pair,
    /// 收起二维码（宿主那边作废令牌）。
    HidePair,
    Revoke(String),
    /// 打开「手机连接（Beta）」总闸（`mobile.beta_set {enabled: true}`）。
    BetaOn,
    /// 二次确认后关闭总闸。
    BetaOff,
    /// 开关中转（`mobile.relay.set`；关之前已确认过）。
    Relay(bool),
    /// 开关这台手机的安全档（`mobile.devices.safety_set`；关之前已确认过）。
    DeviceSafety {
        device_id: String,
        allowed: bool,
    },
}

impl MobilePanel {
    /// 光标停在哪台设备上（不在设备行时 `None`）。
    pub fn device<'a>(&self, state: &'a MobileState) -> Option<&'a Device> {
        self.cursor
            .checked_sub(FIXED_ROWS)
            .and_then(|i| state.devices.get(i))
    }

    /// 设备少了（被移除）时把光标收回到最后一行；总闸关了（只剩「未开启」视图）就整个复位。
    pub fn clamp(&mut self, state: &MobileState) {
        if !state.available {
            *self = Self::default();
            return;
        }
        self.cursor = self.cursor.min(Self::last_row(state));
        if Self::beta_row(state).is_none() {
            self.confirm_beta_off = false;
        }
        self.clamp_settings(state);
        if let Some(id) = &self.confirm {
            if !state.devices.iter().any(|d| &d.id == id) {
                self.confirm = None;
            }
        }
    }

    /// 要不要每秒重画（二维码倒计时在走）。
    pub fn ticking(&self, now: i64) -> bool {
        self.pairing
            .as_ref()
            .is_some_and(|p| matches!(expiry(p.expires_at, now), Expiry::Left(_)))
    }

    pub fn key(&mut self, code: KeyCode, state: &MobileState) -> PanelAction {
        if !state.available {
            return Self::gate_off_key(code, state);
        }
        if self.pairing.is_some() {
            return match code {
                KeyCode::Esc => PanelAction::HidePair,
                KeyCode::Char('r' | 'R') => PanelAction::Pair,
                _ => PanelAction::Stay,
            };
        }
        // 二次确认：只有 Enter / Y 真的移除，别的键一律取消。
        if let Some(id) = self.confirm.take() {
            return match code {
                KeyCode::Enter | KeyCode::Char('y' | 'Y') => PanelAction::Revoke(id),
                _ => PanelAction::Stay,
            };
        }
        if let Some(action) = self
            .beta_confirm_key(code)
            .or_else(|| self.settings_key(code, state))
        {
            return action;
        }
        let last = Self::last_row(state);
        match code {
            KeyCode::Esc => return PanelAction::Close,
            KeyCode::Up => self.cursor = self.cursor.saturating_sub(1),
            KeyCode::Down => self.cursor = (self.cursor + 1).min(last),
            KeyCode::Enter | KeyCode::Char(' ') => match self.cursor {
                ROW_SWITCH => return PanelAction::Toggle,
                ROW_PAIR => return PanelAction::Pair,
                row if Self::beta_row(state) == Some(row) => self.confirm_beta_off = true,
                _ => self.confirm = self.device(state).map(|d| d.id.clone()),
            },
            KeyCode::Delete | KeyCode::Char('d' | 'D') => {
                self.confirm = self.device(state).map(|d| d.id.clone());
            }
            _ => {}
        }
        PanelAction::Stay
    }
}

#[cfg(test)]
mod tests;
