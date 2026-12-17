//! 「手机连接（Beta）」总闸：0.4.4 起手机随行入口默认关闭。
//!
//! 唯一判断来源是账号目录下 `mobile/companion.json` 的 `beta_enabled`（缺省 `false`，
//! 全新安装与升级前的老账本都读成关）。关着时：
//!
//! * 远端控制页不显示手机入口卡（前端只读 `mobile_status.beta_enabled`）；
//! * 宿主不监听任何端口——即使账本里有已配对设备（[`listen_allowed`] 卡在
//!   `ensure_listener` 与启动恢复两处）；
//! * 配对、打开「允许手机连接」、测试推送被拒（[`MOBILE_FEATURE_DISABLED`]），
//!   离线通知静默不发。
//!
//! 改它只经 [`apply_beta`]（设置页命令 [`mobile_beta_set`] 与终端桥 `mobile.beta_set` 共用）：
//! 关闸立即作废二维码、了结待确认的配对、断开所有手机并停止监听；
//! 开闸后若「允许手机连接」开着且有已配对设备，按原逻辑恢复监听。
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

use super::commands::{status_of, MobileStatus};
use super::devices::CompanionFile;
use super::service::{self, devices_changed, ensure_listener, CloseReason, SERVICE};
use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};

/// 总闸关着时配对 / 监听 / 推送被拒的错误码。
pub const MOBILE_FEATURE_DISABLED: &str = "MOBILE_FEATURE_DISABLED";
const MOBILE_FEATURE_DISABLED_MESSAGE: &str = "Phone connection (Beta) is turned off in Settings";
const MOBILE_BETA_SAVE_FAILED: &str = "MOBILE_BETA_SAVE_FAILED";
#[cfg(feature = "gui")]
const OP_BETA_SET: &str = "mobile_beta_set";
/// `ensure_listener` 被总闸拒绝时的内部原因串（只进日志，不给前端）。
pub(super) const LISTEN_REFUSED_REASON: &str = "mobile feature disabled";

/// 是否允许开端口：只看总闸。
pub(super) fn listen_allowed(file: &CompanionFile) -> bool {
    file.beta_enabled
}

/// 启动时是否恢复监听：总闸、「允许手机连接」都开着且有已配对设备。
pub(super) fn should_autostart(file: &CompanionFile) -> bool {
    listen_allowed(file) && file.enabled && !file.devices.is_empty()
}

/// 配对等主动操作的前置检查：总闸关着直接拒绝。
pub(super) fn require_enabled(file: &CompanionFile) -> CommandResult<()> {
    if listen_allowed(file) {
        Ok(())
    } else {
        Err(SerializableError::new(
            MOBILE_FEATURE_DISABLED,
            MOBILE_FEATURE_DISABLED_MESSAGE,
        ))
    }
}

/// 按当前账号读总闸（终端桥 `tui_bridge::mobile` 也只认它）。
pub(crate) fn beta_enabled() -> bool {
    listen_allowed(&CompanionFile::load(&ledger_path()))
}

/// 当前账号的设备账本位置，同 `service::companion_path`。两种宿主共用，经宿主上下文取账号目录。
pub(crate) fn ledger_path() -> std::path::PathBuf {
    CompanionFile::path(&crate::host::app_state().user_root())
}

/// 总闸落盘后要做的事（纯函数，便于测）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BetaFollowUp {
    /// 关闸：走 [`shut_down`]。
    ShutDown,
    /// 开闸且满足自启条件：恢复监听。
    Resume,
    /// 开闸但不必监听。
    Nothing,
}

pub(super) fn follow_up(file: &CompanionFile) -> BetaFollowUp {
    if !listen_allowed(file) {
        BetaFollowUp::ShutDown
    } else if should_autostart(file) {
        BetaFollowUp::Resume
    } else {
        BetaFollowUp::Nothing
    }
}

/// 读账本、改总闸、写回；返回写好的账本。
pub(super) fn persist_beta(
    path: &std::path::Path,
    enabled: bool,
) -> std::io::Result<CompanionFile> {
    let mut file = CompanionFile::load(path);
    file.beta_enabled = enabled;
    file.save(path)?;
    Ok(file)
}

/// 关闸：二维码作废、待确认的配对按拒绝了结、断开所有手机、停止监听。
async fn shut_down() {
    SERVICE
        .tokens
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .revoke();
    // 丢掉 oneshot 发送端，等待中的握手收到 Err 即按拒绝处理。
    SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    SERVICE.close_all(CloseReason::Disabled);
    service::stop_listener().await;
}

/// 设置页「手机连接（Beta）」开关：持久化总闸，关掉立即停止监听并断开已连接的手机。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_beta_set(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<MobileStatus> {
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    let _scope_guard = account_write_guard(&state, &scope_token, OP_BETA_SET).await?;
    apply_beta(enabled).await
}

/// 改总闸的唯一实现：落盘，关闸走 [`shut_down`]、开闸按条件恢复监听，再发
/// `mobile_devices_changed`（图形版各手机入口据此重拉 `mobile_status`，终端桥据此广播 `mobile_status`）。
/// 调用方负责先取账号作用域写守卫。
pub(crate) async fn apply_beta(enabled: bool) -> CommandResult<MobileStatus> {
    let file = {
        let _guard = SERVICE.ledger_lock.lock().await;
        persist_beta(&ledger_path(), enabled)
            .map_err(|error| SerializableError::internal(MOBILE_BETA_SAVE_FAILED, error))?
    };
    match follow_up(&file) {
        BetaFollowUp::ShutDown => shut_down().await,
        BetaFollowUp::Resume => {
            // 开闸本身已成功落盘；恢复监听失败只记日志，用户可在面板里重试配对。
            if let Err(error) = ensure_listener().await {
                tracing::warn!(%error, "mobile companion resume after beta enable failed");
            }
        }
        BetaFollowUp::Nothing => {}
    }
    devices_changed();
    Ok(status_of().await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::devices::MobileDevice;

    fn paired_legacy_file() -> CompanionFile {
        // 升级前的老用户：总开关开着、账本里有设备，但没有 beta_enabled。
        let mut file: CompanionFile =
            serde_json::from_str(r#"{"port":4000,"enabled":true}"#).expect("legacy ledger");
        file.add(MobileDevice {
            device_id: "a".into(),
            name: "phone".into(),
            model: "iPhone16,1".into(),
            os: "iOS 18".into(),
            paired_at: 1,
            last_seen_at: 1,
        })
        .expect("room");
        file
    }

    #[test]
    fn autostart_does_not_listen_by_default_even_with_paired_devices() {
        // 团队版默认关；个人版默认开（`flavor::caps::MOBILE_DEFAULT_ON`）。
        let default_on = crate::flavor::caps::MOBILE_DEFAULT_ON;
        let file = paired_legacy_file();
        assert_eq!(file.beta_enabled, default_on);
        assert_eq!(listen_allowed(&file), default_on);
        assert_eq!(should_autostart(&file), default_on);
    }

    #[test]
    fn pairing_is_refused_by_default() {
        let error = require_enabled(&CompanionFile::default()).expect_err("gate closed");
        assert_eq!(error.code, MOBILE_FEATURE_DISABLED);
        // 老账本没有 beta_enabled：团队版按关拒绝，个人版按开放行（`flavor::caps::MOBILE_DEFAULT_ON`）。
        let expected = match crate::flavor::caps::MOBILE_DEFAULT_ON {
            true => Ok(()),
            false => Err(MOBILE_FEATURE_DISABLED.to_owned()),
        };
        let legacy = require_enabled(&paired_legacy_file()).map_err(|error| error.code.to_string());
        assert_eq!(legacy, expected);
    }

    #[test]
    fn enabling_beta_restores_the_original_behaviour() {
        let mut file = paired_legacy_file();
        file.beta_enabled = true;
        assert!(require_enabled(&file).is_ok());
        assert!(should_autostart(&file));
        file.enabled = false;
        assert!(!should_autostart(&file));
    }

    #[test]
    fn persist_beta_writes_the_ledger_and_keeps_other_fields() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("companion.json");
        paired_legacy_file().save(&path).expect("seed");
        let file = persist_beta(&path, true).expect("on");
        assert!(file.beta_enabled);
        let reloaded = CompanionFile::load(&path);
        assert!(reloaded.beta_enabled && reloaded.enabled);
        assert_eq!(reloaded.devices.len(), 1);
        persist_beta(&path, false).expect("off");
        assert!(!CompanionFile::load(&path).beta_enabled);
    }

    #[test]
    fn closing_the_gate_always_shuts_down() {
        let mut file = paired_legacy_file();
        file.beta_enabled = false;
        assert_eq!(follow_up(&file), BetaFollowUp::ShutDown);
        assert_eq!(follow_up(&CompanionFile::default()), BetaFollowUp::ShutDown);
    }

    #[test]
    fn opening_the_gate_resumes_only_with_switch_on_and_devices() {
        let mut file = paired_legacy_file();
        file.beta_enabled = true;
        assert_eq!(follow_up(&file), BetaFollowUp::Resume);
        file.enabled = false;
        assert_eq!(follow_up(&file), BetaFollowUp::Nothing);
        // 开闸、开关开着，但一台已配对设备都没有：不起监听。
        let empty = CompanionFile {
            beta_enabled: true,
            enabled: true,
            ..CompanionFile::default()
        };
        assert_eq!(follow_up(&empty), BetaFollowUp::Nothing);
    }
}
