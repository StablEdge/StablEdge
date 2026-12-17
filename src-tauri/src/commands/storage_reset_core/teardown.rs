//! 重置前的账号运行时停机、维护窗口租约与凭据清理计数（从 `storage_reset.rs` /
//! `storage_reset/teardown.rs` 移出，两种宿主共用）。内嵌浏览器视图经
//! [`super::EmbeddedViewCloser`] 交给调用方关。

use super::EmbeddedViewCloser;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage_reset::codes;
use crate::security::credential_registry::{CredentialKind, CredentialRegistry};
use crate::state::AppState;
use std::collections::HashSet;

/// CredentialRegistry 之外还有一个已知的 legacy 登录 session 槽。
pub(super) const LEGACY_AUTH_SESSION_SLOTS: usize = 1;

pub(super) struct ResetMaintenanceLease<'a> {
    pub(super) state: &'a AppState,
}

impl Drop for ResetMaintenanceLease<'_> {
    fn drop(&mut self) {
        self.state.end_maintenance();
    }
}

pub(super) async fn teardown_for_reset(
    state: &AppState,
    closer: &dyn EmbeddedViewCloser,
) -> CommandResult<()> {
    state
        .plugin_scheduler
        .pause_and_release()
        .map_err(|error| SerializableError::new(codes::RESET_OP_FAILED, error.to_string()))?;
    let stream_slots = state.stream_abort.write().await.cancel_all();
    for slot in stream_slots {
        if !crate::commands::agent::abort::abort_slot(slot).await {
            return Err(SerializableError::new(
                codes::RESET_OP_FAILED,
                "等待账号流式任务退出超时；重置尚未触碰凭据或磁盘",
            ));
        }
    }
    state.terminal.kill_all().await;
    // 语音：停掉听写并释放麦克风（有上限的阻塞等待放到 blocking 线程）。听写只在开了
    // `dictation` feature 的构建里有（图形版一并打开，纯终端不开）。
    #[cfg(feature = "dictation")]
    {
        let voice_input = state.voice_input.clone();
        let _ = tokio::task::spawn_blocking(move || voice_input.shutdown_audio()).await;
    }
    crate::agent_browser::shutdown_all(&state.agent_browser).await;
    closer
        .close_embedded_views()
        .await
        .map_err(|error| SerializableError::new(codes::RESET_OP_FAILED, error))?;
    state.remote.disconnect_all().await;
    state.channel.teardown_account_scope().await;
    state.plugin_events.clear();
    state.plugin_manager.stop_all().await;
    state
        .plugin_studio
        .stop_preview()
        .await
        .map_err(|error| SerializableError::new(codes::RESET_OP_FAILED, error.to_string()))?;
    state.plugin_studio.revoke().await;
    state.worker_broker.clear_sessions().await;
    state.plugin_oauth.teardown_account_scope().await;
    state
        .ai_runtime
        .clear_sessions()
        .await
        .map_err(|error| SerializableError::new(codes::RESET_OP_FAILED, error.to_string()))?;
    state.plugin_workspace.clear_sessions();
    state.purge_skill_runtime().await;

    let _sidecar_lifecycle = state.sidecar_lifecycle_lock.lock().await;
    if let Some(mut manager) = state.sidecar_manager.write().await.take() {
        manager.stop().await;
    }
    *state.sidecar_generation.write().await = None;
    Ok(())
}

/// 预览与执行前核对用的凭据清理条数（与 `storage_reset::clear_registered_credentials` 同口径：
/// 全局 legacy Browser Vault key 保留不计）。
pub(super) fn planned_credential_cleanup_count(
    registry: &CredentialRegistry,
) -> Result<usize, crate::security::error::SecurityError> {
    let mut keys = HashSet::new();
    for row in registry.list_current_scope()? {
        keys.insert(row.keyring_key);
        let Some(legacy_key) = row.legacy_key else {
            continue;
        };
        let preserve_global_browser_vault = row.locator.kind == CredentialKind::BrowserVault
            && legacy_key == crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY;
        if !preserve_global_browser_vault {
            keys.insert(legacy_key);
        }
    }
    Ok(keys.len() + LEGACY_AUTH_SESSION_SLOTS)
}
