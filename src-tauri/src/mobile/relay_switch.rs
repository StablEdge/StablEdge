//! 中转开关与生效地址（两种宿主都编）：图形版设置命令（`relay_commands`）与终端桥
//! `mobile.relay.set` / `mobile.status` 共用。地址设置（只剩清掉升级前的覆盖值）在
//! [`super::relay_settings`]，只在图形版里编。
use serde::Serialize;
use specta::Type;

use super::devices::CompanionFile;
use super::events::MobileRelayStatePayload;
use super::relay::codes::MOBILE_RELAY_ENABLED_SAVE_FAILED;
use super::relay::constants::DEFAULT_RELAY_URL;
use super::relay_host;
use super::service::{companion_path, SERVICE};
use crate::commands::error::{CommandResult, SerializableError};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct MobileRelayUrl {
    /// 当前生效的中转基础地址（无末尾 `/`）。
    pub url: String,
    /// 没有覆盖、用的是内置默认地址。
    pub is_default: bool,
    pub default_url: String,
    /// 中转开关（面板状态行的 Switch）；默认开。关掉只断开控制连接，局域网照常。
    pub enabled: bool,
}

pub fn view(file: &CompanionFile) -> MobileRelayUrl {
    let url = relay_host::relay_url(file);
    MobileRelayUrl {
        // 覆盖值一律忽略，生效地址就是内置默认。
        is_default: url == DEFAULT_RELAY_URL.trim_end_matches('/'),
        url,
        default_url: DEFAULT_RELAY_URL.to_owned(),
        enabled: !file.relay_disabled,
    }
}

/// 账本里当前的中转设置。
pub(crate) fn current() -> MobileRelayUrl {
    view(&CompanionFile::load(&companion_path()))
}

/// 中转连接现状（`mobile_relay_state` 事件的冷启动补读）。
pub(crate) fn state() -> MobileRelayStatePayload {
    super::relay_state::current()
}

/// 单独开关中转（`mobile_relay_set_enabled` / 终端 `mobile.relay.set`；调用方已取 scope 守卫）：
/// 落账本 `relay_disabled`；关闭断开控制连接并广播 `disabled`，打开时监听器在跑就按门槛重新起。
///
/// 关闭**不作废 rv**、不删 vault 里的中转凭据：已配对手机手里的设备票据绑定在这个 rv 上，
/// 重新打开时沿用同一个 rv，手机不用重新配对就能再经中转连上。
pub(crate) async fn set_enabled(enabled: bool) -> CommandResult<MobileRelayUrl> {
    let file = {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        file.relay_disabled = !enabled;
        file.save(&path).map_err(|_| {
            SerializableError::new(
                MOBILE_RELAY_ENABLED_SAVE_FAILED,
                "Could not save the relay switch",
            )
        })?;
        file
    };
    tracing::info!(enabled, "mobile relay toggled");
    if !enabled {
        relay_host::stop();
    } else if SERVICE.listener.lock().await.is_some() && relay_host::allowed(&file) {
        relay_host::ensure_running().await;
    }
    Ok(view(&file))
}
