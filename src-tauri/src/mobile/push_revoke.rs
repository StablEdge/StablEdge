//! 中转推送句柄的摘下与作废（relay-service.md §6.2）：移除设备、手机换句柄时用。
//!
//! 从 `push_route.rs` 挪出来：吊销设备（终端桥也走）要用；选路与发送仍在 `push_route`
//! （方案 C 第 2 步起两种宿主都编）。
use super::devices::{CompanionFile, RelayPushHandle};
use super::relay::push_constants::REVOKE_REASON_UNPAIR;
use super::relay::push_send::revoke_handle;
use super::relay::register::http_client;
use super::vault::SecretBundle;

pub(super) type Replaced = (RelayPushHandle, String);

/// 移除设备时摘下它的中转句柄（调用方持有 `ledger_lock`，随后自己写回 vault 与账本）。
pub(super) fn detach(
    file: &CompanionFile,
    bundle: &mut SecretBundle,
    device_id: &str,
) -> Option<Replaced> {
    let secret = bundle.push_secrets.remove(device_id)?;
    Some((file.relay_push.get(device_id)?.clone(), secret))
}

/// 后台作废句柄（§6.2）；失败只记日志——句柄 90 天无 send 中转会自行清理。
pub(super) fn spawn_revoke(handle: Option<Replaced>, reason: &'static str) {
    let Some((handle, secret)) = handle else {
        return;
    };
    crate::runtime::spawn_background(async move {
        revoke_handle(
            &http_client(),
            &handle.relay_url,
            &handle.push_id,
            &secret,
            reason,
        )
        .await;
    });
}

/// 用户在桌面移除手机：用该设备的 push_secret 作废句柄（§6.2）。
pub(super) fn revoke_on_unpair(handle: Option<Replaced>) {
    spawn_revoke(handle, REVOKE_REASON_UNPAIR);
}
