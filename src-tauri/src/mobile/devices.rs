//! 已配对设备账本（docs/手机随行配对方案.md §5）。
//!
//! 落在账号目录下的 `mobile/companion.json`，**只放元数据**：设备密钥与证书私钥在系统钥匙串
//! （[`super::vault`]）。权限不在这里：手机等同本人坐在电脑前，按桌面当前的模式与权限走，
//! 不另设设备权限档。
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

/// 最多同时配对的设备数。
pub const MAX_DEVICES: usize = 8;
const NAME_MAX_CHARS: usize = 40;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MobileDevice {
    pub device_id: String,
    /// 桌面侧显示名，可重命名。
    pub name: String,
    pub model: String,
    pub os: String,
    pub paired_at: i64,
    pub last_seen_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanionFile {
    /// 上次成功监听的端口：固定下来，已配对的手机重连不用重扫。
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    // 设置页「手机连接（Beta）」总闸，见 [`super::feature`]。缺省取能力位 `MOBILE_DEFAULT_ON`：
    // 团队版为关（全新安装与老账本都不监听、不显示入口），Me 为开；字段每次都落盘，用户关过就按关。
    #[serde(default = "default_beta_enabled")]
    pub beta_enabled: bool,
    #[serde(default)]
    pub devices: Vec<MobileDevice>,
    /// device_id → 手机上报的 APNs token（`device.push_token`，以最后一次为准）。
    /// token 不是机密：没有推送密钥它什么也做不了。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub push_tokens: BTreeMap<String, PushToken>,
    /// 中转模式总闸：缺省开（字段取反，老账本与全新安装都读成开）；只在 Beta 总闸开着时生效。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub relay_disabled: bool,
    /// 中转基础地址覆盖；空则用 [`super::relay::constants::DEFAULT_RELAY_URL`]。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<String>,
    /// device_id → 手机 Noise 静态公钥。公钥不是机密；d: 会话握手后拿它比对。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub phone_keys: BTreeMap<String, PhoneKey>,
    /// device_id → 中转推送句柄的公开部分（relay-service.md §5.3）；`push_secret` 在 vault。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub relay_push: BTreeMap<String, RelayPushHandle>,
    /// 中转回过 410 `handle_gone` 的设备：推送不可用，等手机重发 `device.push_token`。
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub push_gone: BTreeSet<String>,
    /// 最近一次握手在 `caps` 里声明了 `inbox` 的设备（D9）：离线时据此选收件类推送的 kind，
    /// 没记过的按「没声明」（[`super::inbox_caps`]）。
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub inbox_caps: BTreeSet<String>,
    #[serde(flatten)]
    pub safety: super::devices_safety::SafetyLedger,
}

/// 手机在 `device.push_token` 里交来的中转句柄（不含 `push_secret`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayPushHandle {
    pub push_id: String,
    /// 手机注册句柄时用的中转基础地址（可能与桌面的会合中转不同）。
    pub relay_url: String,
    /// `sandbox` 或 `production`，只做展示与诊断。
    pub env: String,
    pub kv: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhoneKey {
    /// base64url 32 字节。
    pub phone_static_pub: String,
    pub source: PhoneKeySource,
}

/// 公钥是从哪条路得来的：中转配对取自 Noise 握手，局域网配对取自 `pair.hello.noise_static`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PhoneKeySource {
    Relay,
    Lan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PushToken {
    pub token: String,
    /// `sandbox` 或 `production`。
    pub env: String,
}

impl PushToken {
    /// 只收十六进制 token（APNs 现在是 64 位，留余量）与两种环境。
    pub fn parse(token: &str, env: &str) -> Option<Self> {
        let token = token.trim().to_ascii_lowercase();
        let hex = (32..=200).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_hexdigit());
        let env = match env {
            "sandbox" | "production" => env.to_owned(),
            _ => return None,
        };
        hex.then_some(Self { token, env })
    }
}

fn default_enabled() -> bool {
    true
}

fn default_beta_enabled() -> bool {
    crate::flavor::caps::MOBILE_DEFAULT_ON
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LedgerError {
    Full,
    Unknown,
    EmptyName,
}

impl CompanionFile {
    pub fn path(user_root: &Path) -> PathBuf {
        user_root.join("mobile").join("companion.json")
    }

    /// 读不到或坏了都按空账本：坏文件不该让整个功能起不来，只是需要重新配对。
    fn fresh() -> Self {
        Self {
            enabled: true,
            beta_enabled: default_beta_enabled(),
            ..Self::default()
        }
    }

    pub fn load(path: &Path) -> Self {
        match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                tracing::warn!(%error, "mobile companion file is corrupt; starting empty");
                Self::fresh()
            }),
            Err(_) => Self::fresh(),
        }
    }

    /// 先写临时文件再改名，半截文件不会顶掉好文件。
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let tmp = path.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, path)
    }

    pub fn device(&self, device_id: &str) -> Option<&MobileDevice> {
        self.devices.iter().find(|item| item.device_id == device_id)
    }

    pub fn add(&mut self, device: MobileDevice) -> Result<(), LedgerError> {
        if self.devices.len() >= MAX_DEVICES {
            return Err(LedgerError::Full);
        }
        self.devices
            .retain(|item| item.device_id != device.device_id);
        self.devices.push(device);
        Ok(())
    }

    pub fn rename(&mut self, device_id: &str, name: &str) -> Result<MobileDevice, LedgerError> {
        let name = clean_name(name);
        if name.is_empty() {
            return Err(LedgerError::EmptyName);
        }
        let device = self
            .devices
            .iter_mut()
            .find(|item| item.device_id == device_id)
            .ok_or(LedgerError::Unknown)?;
        device.name = name;
        Ok(device.clone())
    }

    pub fn remove(&mut self, device_id: &str) -> Result<(), LedgerError> {
        let before = self.devices.len();
        self.devices.retain(|item| item.device_id != device_id);
        self.push_tokens.remove(device_id);
        self.phone_keys.remove(device_id);
        self.relay_push.remove(device_id);
        self.push_gone.remove(device_id);
        self.inbox_caps.remove(device_id);
        self.safety.forget(device_id);
        if self.devices.len() == before {
            return Err(LedgerError::Unknown);
        }
        Ok(())
    }

    pub fn touch(&mut self, device_id: &str, now: i64) {
        if let Some(device) = self.devices.iter_mut().find(|d| d.device_id == device_id) {
            device.last_seen_at = now;
        }
    }
}

/// 手机报上来的名字只作展示：去控制字符、截长度。
pub fn clean_name(raw: &str) -> String {
    raw.chars()
        .filter(|ch| !ch.is_control())
        .take(NAME_MAX_CHARS)
        .collect::<String>()
        .trim()
        .to_owned()
}

#[cfg(test)]
#[path = "devices_tests.rs"]
mod tests;
