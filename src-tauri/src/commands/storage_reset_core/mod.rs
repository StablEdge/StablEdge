//! 重置当前账号数据的宿主核心（方案 C 支5b，N17）：预览计划、执行重置，两种宿主共用。
//!
//! 图形版命令（`commands::storage_reset`）与纯终端桥 `account.reset_data.*`
//! （`tui_bridge::reset_data`）都调这里。执行顺序、不动的边界与错误码见
//! [`crate::commands::storage_reset`] 模块文档；本模块只把命令体从 tauri 拆出来：
//!
//! - 入口收 `&HostContext`，`AppState` 经它取；
//! - 停机时要关的内嵌浏览器 WebView 只有图形宿主有，经 [`EmbeddedViewCloser`] 交给调用方：
//!   图形版传关 WebView 的实现，纯终端传 [`NoEmbeddedViews`]。

mod teardown;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage_reset::{
    clear_registered_credentials, codes, StorageResetReport, CONFIRM_PHRASE,
};
use crate::host::context::HostContext;
use crate::security::credential_registry::CredentialRegistry;
use crate::state::AccountScopeToken;
use crate::storage::reset::{build_reset_plan, StorageResetPlan};
use futures_util::future::BoxFuture;
use teardown::{
    planned_credential_cleanup_count, teardown_for_reset, ResetMaintenanceLease,
    LEGACY_AUTH_SESSION_SLOTS,
};

/// 成功后前端要清掉的 localStorage 键（静态白名单，见 [`StorageResetReport`]）。
const LOCALSTORAGE_KEYS_TO_CLEAR: [&str; 2] = ["se_auth", "se_auth_token"];

/// 停机时关掉宿主自己的内嵌浏览器视图（图形版的浏览器标签 WebView）。
pub trait EmbeddedViewCloser: Send + Sync {
    /// 关掉全部内嵌浏览器视图并等句柄释放；失败返回可读原因（重置随即中止，凭据与磁盘未动）。
    fn close_embedded_views(&self) -> BoxFuture<'_, Result<(), String>>;
}

/// 没有内嵌浏览器视图的宿主（纯终端）。
pub struct NoEmbeddedViews;

impl EmbeddedViewCloser for NoEmbeddedViews {
    fn close_embedded_views(&self) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
}

/// 执行重置的请求：确认短语、预览时的计划哈希与当前账号作用域令牌。
pub struct ResetRequest {
    pub confirm_phrase: String,
    pub expected_plan_hash: String,
    pub scope_token: AccountScopeToken,
}

fn registry_for(
    scope: &crate::state::AccountScopeSnapshot,
    stage: &str,
) -> CommandResult<CredentialRegistry> {
    CredentialRegistry::for_scope(scope).map_err(|error| {
        SerializableError::new(
            codes::RESET_OP_FAILED,
            format!("credential registry unavailable {stage}: {error}"),
        )
    })
}

/// 纯预览：由 StorageDomainRegistry 与当前账号 CredentialRegistry 生成执行计划。
pub async fn preview(
    ctx: &HostContext,
    scope_token: AccountScopeToken,
) -> CommandResult<StorageResetPlan> {
    let state = ctx.state();
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        Some(&scope_token),
        "storage_reset_preview",
    )?;
    let scope = state.account_scope_snapshot();
    let config = state.user_config.read().await.clone();
    let registry = registry_for(&scope, "for reset preview")?;
    let keyring_items = planned_credential_cleanup_count(&registry).map_err(|error| {
        SerializableError::new(
            codes::RESET_OP_FAILED,
            format!("credential registry scan failed: {error}"),
        )
    })?;
    build_reset_plan(&scope, &config, keyring_items)
        .map_err(|error| SerializableError::new(codes::RESET_OP_FAILED, error))
}

/// Registry 驱动的当前账号重置执行器（顺序与失败语义见 `commands::storage_reset` 模块文档）：
/// confirm phrase → 停机 → keyring → 磁盘。停机后的任何失败都保持维护窗口直到重启。
pub async fn run(
    ctx: &HostContext,
    closer: &dyn EmbeddedViewCloser,
    request: ResetRequest,
) -> CommandResult<StorageResetReport> {
    if request.confirm_phrase != CONFIRM_PHRASE {
        return Err(SerializableError::new(
            codes::RESET_CONFIRM_REJECTED,
            format!(
                "confirm_phrase must equal `{}`; reset rejected to prevent accidental invocation",
                CONFIRM_PHRASE
            ),
        ));
    }
    let state = ctx.state();
    let _lifecycle_guard = state.account_scope_switch_lock.lock().await;
    let _write_drain = state.account_scope_write_lock.write().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        Some(&request.scope_token),
        "storage_reset_current_user_data",
    )?;
    if !state.try_begin_maintenance() {
        return Err(SerializableError::retryable(
            crate::commands::scope_guard::MAINTENANCE_ACTIVE,
            "数据维护期间不能重置当前账号",
        ));
    }
    let maintenance = ResetMaintenanceLease { state };

    let scope = state.account_scope_snapshot();
    let user_root = scope.user_root.clone();
    let keyring = state.keyring.clone();
    let registry = registry_for(&scope, "before disk wipe; user_root NOT touched. cause")?;
    let planned_keyring_items = planned_credential_cleanup_count(&registry).map_err(|error| {
        SerializableError::new(
            codes::RESET_OP_FAILED,
            format!("credential registry scan failed before disk wipe: {error}"),
        )
    })?;
    let config = state.user_config.read().await.clone();
    let plan = build_reset_plan(&scope, &config, planned_keyring_items)
        .map_err(|error| SerializableError::new(codes::RESET_OP_FAILED, error))?;
    if plan.plan_hash != request.expected_plan_hash {
        return Err(SerializableError::new(
            codes::RESET_PLAN_STALE,
            "重置计划已变化，请重新预览后再确认",
        ));
    }

    // 从停机开始，账号运行时已不可用：任何失败都只能通过重启恢复。失败时保持维护窗口，
    // 防止普通命令在半重置状态上重建数据库或凭据。
    if let Err(error) = teardown_for_reset(state, closer).await {
        std::mem::forget(maintenance);
        return Err(SerializableError::new(
            codes::RESET_INTERRUPTED,
            format!(
                "account runtime stopped but credentials and user_root NOT touched. cause: {}",
                error.message
            ),
        ));
    }

    // Step 1 — registry 驱动的 v2 + 独占 legacy keyring 清理：
    // 全局 legacy Browser Vault key 仍可能被其他历史 user_root 使用，必须保留。
    // 删除幂等，失败后重启并重新登录即可重试。
    let keyring_items_cleared =
        match clear_registered_credentials(&registry, |key| keyring.delete_raw(key)) {
            Ok(count) => count,
            Err(error) => {
                std::mem::forget(maintenance);
                return Err(SerializableError::new(
                    codes::RESET_PARTIAL,
                    format!(
                        "registered keyring clear failed before disk wipe; \
                         user_root NOT touched. cause: {error}"
                    ),
                ));
            }
        };

    // Step 2 — legacy 登录 session 清理，直至 auth session 也迁入 registry。
    if let Err(error) = keyring.delete_auth_sessions(&scope.tenant_id, &scope.user_hash) {
        std::mem::forget(maintenance);
        return Err(SerializableError::new(
            codes::RESET_PARTIAL,
            format!("keyring clear failed before disk wipe; user_root NOT touched. cause: {error}"),
        ));
    }
    // Step 2b — 受信设备凭证（Q-104）：不在 registry 里，按当前会话账号精确删。Me 没有受信设备。
    #[cfg(not(feature = "me"))]
    let trust_items_cleared = match crate::commands::device_trust::purge_for_reset(state).await {
        Ok(count) => count,
        Err(error) => {
            std::mem::forget(maintenance);
            return Err(error);
        }
    };
    #[cfg(feature = "me")]
    let trust_items_cleared = 0;

    // Step 3 — 磁盘：keyring 已清的事实通过 message 透传，让前端在 Err 路径上也能可靠地走
    // "未登录"分支清 localStorage 标志位，不会因为后端失败就把已失效的登录态保留在 UI 上。
    let removed = match remove_user_root(state.config_dir.clone(), user_root.clone()).await {
        Ok(removed) => removed,
        Err(cause) => {
            std::mem::forget(maintenance);
            return Err(SerializableError::new(
                codes::RESET_PARTIAL,
                format!(
                    "remove_dir_all({}) failed after keyring clear; keyring_already_cleared=true. cause: {cause}",
                    user_root.display(),
                ),
            ));
        }
    };

    tracing::warn!(
        "storage_reset_current_user_data: keyring_cleared=true user_root_removed={}",
        removed
    );
    // 成功后保持维护窗口，阻止客户端在重启前通过普通命令重建刚删除的库。
    // 失败路径仍由 Drop 自动解锁，允许用户修复后重试。
    std::mem::forget(maintenance);

    Ok(StorageResetReport {
        user_root_removed: removed,
        keyring_cleared: true,
        // Auth session is an additional known slot outside CredentialRegistry until its final
        // migration. Deletion is idempotent, so report the planned slot count.
        keyring_items_cleared: keyring_items_cleared
            + LEGACY_AUTH_SESSION_SLOTS
            + trust_items_cleared,
        deleted_domain_ids: plan
            .delete_domains
            .into_iter()
            .map(|item| item.domain_id)
            .collect(),
        preserved_external_domain_ids: plan
            .preserved_external
            .into_iter()
            .map(|item| item.domain_id)
            .collect(),
        localstorage_keys_to_clear: Vec::from(LOCALSTORAGE_KEYS_TO_CLEAR.map(str::to_owned)),
    })
}

/// 撤掉指向本账号的浏览器 profile 迁移标记后删 `user_root`；目录本来就不在时返回 `false`。
/// 失败原因含 blocking 线程 join 失败（与原实现的两条 `RESET_PARTIAL` 文案合并为一条）。
async fn remove_user_root(
    config_dir: std::path::PathBuf,
    user_root: std::path::PathBuf,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        crate::commands::browser_profile_pending::cancel_pending_profile_migration(
            &config_dir,
            &user_root,
        )
        .map_err(std::io::Error::other)?;
        if !user_root.exists() {
            return Ok::<bool, std::io::Error>(false);
        }
        crate::storage::reset::remove_user_root(&user_root)?;
        Ok(true)
    })
    .await
    .map_err(|error| format!("blocking-join failed: {error}"))?
    .map_err(|error| error.to_string())
}
