//! 沙箱联网助手的共用主体（支8b）：查看状态、安装 / 修复 / 移除。图形版命令（`commands::sandbox_network`）
//! 与终端桥（`tui_bridge::memory_admin`）都调这里。
//!
//! 本平台支不支持照搬改造前图形版 `sandbox_network_status` 的同一个来源（见 [`status`]）；
//! 不支持时 configure 由底层回不可用。安装 / 修复 / 移除在本机桌面上弹系统提权确认。
//! 配置成功后发 `settings_changed{section: "sandbox_network"}`。

use serde::Serialize;
use specta::Type;

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::memory_core::{fields, notify_settings_changed, sections, SettingsInitiator};
use crate::security::sandbox::{self, NetworkServiceHealth};

/// 配置失败（或用户取消了提权确认）时的错误码。
pub(crate) const SETUP_FAILED: &str = "SANDBOX_NETWORK_SETUP_FAILED";
/// 原文同改造前的图形版命令（线上不变）。
const SETUP_FAILED_MESSAGE: &str =
    "Windows sandbox network helper setup failed or UAC was cancelled";

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxNetworkStatus {
    pub supported: bool,
    pub development_mode: bool,
    pub installed: bool,
    pub healthy: bool,
    /// 服务在跑但协议版本过旧（升级后仍是老助手），设置页据此提示「需要修复」。
    pub outdated: bool,
    pub requires_setup: bool,
}

/// 对联网助手的操作（线上字面值 `install` / `repair` / `remove`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SandboxNetworkAction {
    Install,
    Repair,
    Remove,
}

impl SandboxNetworkAction {
    pub(crate) const INSTALL: &'static str = "install";
    pub(crate) const REPAIR: &'static str = "repair";
    pub(crate) const REMOVE: &'static str = "remove";

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Install => Self::INSTALL,
            Self::Repair => Self::REPAIR,
            Self::Remove => Self::REMOVE,
        }
    }

    /// 认不出的字面值回 `None`。
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            Self::INSTALL => Some(Self::Install),
            Self::REPAIR => Some(Self::Repair),
            Self::REMOVE => Some(Self::Remove),
            _ => None,
        }
    }
}

/// 当前状态（只读本机服务，不需要宿主状态）。`developmentMode` 是构建档位（调试构建），不是平台判断。
/// `supported` 是改造前 `commands::sandbox_network::sandbox_network_status` 的原表达式原样搬来（联网助手
/// 只有 Windows 版），没有新增门控。
pub(crate) async fn status() -> SandboxNetworkStatus {
    let supported = cfg!(target_os = "windows");
    let installed = sandbox::windows_network_service_installed();
    let health = if installed {
        sandbox::windows_network_service_health().await
    } else {
        NetworkServiceHealth::Unavailable
    };
    let healthy = health == NetworkServiceHealth::Ready;
    SandboxNetworkStatus {
        supported,
        development_mode: cfg!(debug_assertions),
        installed,
        healthy,
        outdated: health == NetworkServiceHealth::Outdated,
        requires_setup: supported && (!installed || !healthy),
    }
}

/// 安装 / 修复 / 移除，成功后返回新状态。
pub(crate) async fn configure(
    ctx: &HostContext,
    action: SandboxNetworkAction,
    initiator: SettingsInitiator,
) -> CommandResult<SandboxNetworkStatus> {
    sandbox::configure_windows_network_service(action.as_str())
        .await
        .map_err(|_| SerializableError::unavailable(SETUP_FAILED, SETUP_FAILED_MESSAGE))?;
    notify_settings_changed(
        ctx,
        sections::SANDBOX_NETWORK,
        fields::SANDBOX_NETWORK,
        initiator,
    );
    Ok(status().await)
}

#[cfg(test)]
#[path = "sandbox_network_core_tests.rs"]
mod tests;
