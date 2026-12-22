//! 合盖继续工作（macOS 专属，保护清单 §47）。
//!
//! Mac 合上盖子默认会睡眠，睡着时手机连不上电脑。打开本功能后，由随 App 打包的后台助手
//! （LaunchDaemon，`src-tauri/lid-helper/`，经 SMAppService 注册、用户在「登录项」里允许一次）
//! 关掉整机睡眠；用电池时电量低于阈值、Mac 过热、StablEdge 退出 / 崩溃 / 卡死时助手自己恢复睡眠。
//!
//! 设置是本机级的（不分账号，未登录时也要生效），存在数据根下的 `lid_awake.json`。
//! 其它平台：命令照常注册，状态恒为 `unsupported`，前端不渲染入口。

#[cfg(target_os = "macos")]
mod macos;

use serde::{Deserialize, Serialize};
use specta::Type;

/// 本功能的设置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LidAwakeConfig {
    pub enabled: bool,
    /// 用电池时电量低于这个百分比就恢复睡眠；0 = 不限。
    pub battery_threshold: u8,
    /// Mac 过热（thermal state ≥ serious）时恢复睡眠。
    pub thermal_guard: bool,
}

impl Default for LidAwakeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            battery_threshold: DEFAULT_BATTERY_THRESHOLD,
            thermal_guard: true,
        }
    }
}

pub const DEFAULT_BATTERY_THRESHOLD: u8 = 20;
/// 自定义阈值允许的范围（0 单独表示不限）。
pub const MAX_BATTERY_THRESHOLD: u8 = 95;

/// 只改传入的字段。
#[derive(Debug, Clone, Copy, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LidAwakeConfigPatch {
    pub enabled: Option<bool>,
    pub battery_threshold: Option<u8>,
    pub thermal_guard: Option<bool>,
}

impl LidAwakeConfig {
    pub fn apply(mut self, patch: LidAwakeConfigPatch) -> Self {
        if let Some(enabled) = patch.enabled {
            self.enabled = enabled;
        }
        if let Some(threshold) = patch.battery_threshold {
            self.battery_threshold = threshold.min(MAX_BATTERY_THRESHOLD);
        }
        if let Some(thermal) = patch.thermal_guard {
            self.thermal_guard = thermal;
        }
        self
    }
}

/// 后台助手在系统里的登记状态（SMAppService.status）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LidHelperStatus {
    /// 本机 / 本构建用不了（非 macOS、macOS 12、开发态裸二进制）。
    Unavailable,
    NotRegistered,
    /// 已登记，等用户在「系统设置 › 通用 › 登录项」里允许。
    RequiresApproval,
    Enabled,
    /// 包里找不到助手的 plist（打包缺件）。
    NotFound,
}

/// 合盖继续工作此刻的效果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LidAwakeState {
    Unsupported,
    /// 开关关着。
    Off,
    /// 开关刚打开，还没拿到助手的回复。
    Starting,
    /// 合盖不睡正在生效。
    Active,
    /// 用电池且电量低于阈值，已恢复睡眠；接上电源后自动恢复。
    PausedBattery,
    /// Mac 过热，已恢复睡眠；降温后自动恢复。
    PausedThermal,
    /// 后台助手还没被允许。
    NeedsApproval,
    /// 助手已允许但连不上（签名不符 / 助手异常）。
    HelperUnreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LidAwakeStatus {
    pub supported: bool,
    /// `not_macos` / `macos_version`（需要 macOS 13+）/ `unbundled`（开发态裸二进制）。
    pub unsupported_reason: Option<String>,
    pub config: LidAwakeConfig,
    pub helper: LidHelperStatus,
    pub state: LidAwakeState,
    pub has_battery: bool,
    pub battery_percent: Option<u8>,
    pub on_ac: bool,
}

impl LidAwakeStatus {
    pub fn unsupported(reason: &str, config: LidAwakeConfig) -> Self {
        Self {
            supported: false,
            unsupported_reason: Some(reason.to_string()),
            config,
            helper: LidHelperStatus::Unavailable,
            state: LidAwakeState::Unsupported,
            has_battery: false,
            battery_percent: None,
            on_ac: true,
        }
    }
}

fn config_path() -> std::path::PathBuf {
    crate::storage::data_root::config_dir().join("lid_awake.json")
}

pub(crate) fn load_config() -> LidAwakeConfig {
    std::fs::read(config_path())
        .ok()
        .and_then(|bytes| serde_json::from_slice::<LidAwakeConfig>(&bytes).ok())
        .map(|mut config| {
            config.battery_threshold = config.battery_threshold.min(MAX_BATTERY_THRESHOLD);
            config
        })
        .unwrap_or_default()
}

pub(crate) fn save_config(config: &LidAwakeConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let staging = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(&staging, bytes).map_err(|e| format!("write {}: {e}", staging.display()))?;
    std::fs::rename(&staging, &path).map_err(|e| format!("rename {}: {e}", path.display()))
}

/// 当前状态（只读内存里的快照，不碰系统）。
pub fn status() -> LidAwakeStatus {
    #[cfg(target_os = "macos")]
    {
        macos::status()
    }
    #[cfg(not(target_os = "macos"))]
    {
        LidAwakeStatus::unsupported("not_macos", load_config())
    }
}

/// 改设置；打开时顺带登记后台助手（首次会出现「已添加后台项目」通知）。返回改完后的状态。
pub fn set(patch: LidAwakeConfigPatch) -> Result<LidAwakeStatus, String> {
    #[cfg(target_os = "macos")]
    {
        macos::set(patch)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = patch;
        Err("lid awake is only available on macOS".into())
    }
}

/// 打开「系统设置 › 通用 › 登录项」，让用户允许后台助手。
pub fn open_login_items() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::open_login_items()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("lid awake is only available on macOS".into())
    }
}

/// 关掉功能并注销后台助手（助手收到 SIGTERM 会先恢复睡眠）。
pub fn uninstall() -> Result<LidAwakeStatus, String> {
    #[cfg(target_os = "macos")]
    {
        macos::uninstall()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("lid awake is only available on macOS".into())
    }
}

/// 菜单栏托盘勾选项：开 ↔ 关。
#[cfg(target_os = "macos")]
pub fn toggle() -> Result<LidAwakeStatus, String> {
    macos::toggle()
}

/// 应用启动时调用：后台线程按设置连助手、每 10 秒报平安；状态变了广播
/// `lid_awake_status_changed`。
pub fn start(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    macos::start_with_app(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// 应用退出时调用：通知助手恢复睡眠（进程退出、连接断开时助手也会自己恢复）。
pub fn shutdown() {
    #[cfg(target_os = "macos")]
    macos::shutdown();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_only_changes_given_fields_and_clamps_threshold() {
        let base = LidAwakeConfig::default();
        let next = base.apply(LidAwakeConfigPatch {
            enabled: Some(true),
            battery_threshold: Some(250),
            thermal_guard: None,
        });
        assert!(next.enabled);
        assert_eq!(next.battery_threshold, MAX_BATTERY_THRESHOLD);
        assert!(next.thermal_guard);
    }

    #[test]
    fn config_defaults_fill_missing_fields() {
        let config: LidAwakeConfig = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(config.enabled);
        assert_eq!(config.battery_threshold, DEFAULT_BATTERY_THRESHOLD);
        assert!(config.thermal_guard);
    }

    #[test]
    fn unsupported_status_is_inert() {
        let status = LidAwakeStatus::unsupported("not_macos", LidAwakeConfig::default());
        assert!(!status.supported);
        assert_eq!(status.state, LidAwakeState::Unsupported);
        assert_eq!(status.helper, LidHelperStatus::Unavailable);
    }
}
