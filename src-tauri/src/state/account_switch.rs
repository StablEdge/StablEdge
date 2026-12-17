//! 运行期账号作用域切换事务。

#[cfg(feature = "gui")]
use super::account_switch_gui::{close_embedded_browser_tabs, reset_window_state};
use super::switch_timing::{lock_name, timed_lock};
use super::{AccountScopePhase, AccountScopeToken, AppState, SidecarLifecycle};
use crate::commands::error::{SerializableError, SerializableErrorDetails};
use crate::security::{FileSecurityGuard, UserConfig};
use std::sync::atomic::Ordering;

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "me", allow(dead_code))]
pub struct AccountScopeSwitchResult {
    pub changed: bool,
    pub revision: u64,
    pub tenant_id: String,
    pub user_hash: String,
    pub scope_token: AccountScopeToken,
}

#[cfg_attr(feature = "me", allow(dead_code))]
fn switch_error(stage: &str, message: impl std::fmt::Display) -> SerializableError {
    let message = message.to_string();
    tracing::error!(
        stage,
        error = %message,
        "account scope switch failed"
    );
    // 子阶段放进结构化 details，前端据此在失败提示上附诊断引用，无需解析 message。
    SerializableError::new(
        crate::commands::app_identity::codes::SCOPE_SWITCH_FAILED,
        format!("账号作用域切换失败（{stage}）: {message}"),
    )
    .with_details(SerializableErrorDetails {
        key: Some(stage.to_string()),
        ..Default::default()
    })
}

/// 严格串行执行旧作用域 teardown、发布新作用域、服务换绑和 sidecar 重启。
///
/// 任一步失败都返回 `Err`。一旦 teardown 开始，失败路径刻意保持服务关闭，
/// 不尝试用部分旧状态“回滚”，避免旧账号资源在前端误判成功后继续可用。
/// 只有图形版才有的窗口 / 标签步骤见 `account_switch_gui`（纯终端跳过）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub async fn switch_to_persisted_identity(
    state: &AppState,
) -> Result<AccountScopeSwitchResult, SerializableError> {
    let _switch = timed_lock(
        lock_name::ACCOUNT_SCOPE_SWITCH,
        state.account_scope_switch_lock.lock(),
    )
    .await;
    let current = state.account_scope.snapshot();
    let persisted = state
        .auth
        .load_active_identity()
        .map_err(|error| switch_error("resolve.identity", error))?;
    let preview = super::account_scope::resolve_account_scope(
        &state.auth,
        &state.config_dir,
        persisted.as_ref(),
    )
    .map_err(|error| switch_error("resolve", error))?;

    // 每个窗口启动都会走到这里；身份未变时既不冻结写入也不递增版本号，
    // 否则后开的窗口会让先开窗口手里的作用域令牌与浏览器标签 label 全部失效。
    if current == preview {
        let revision = state.account_scope_revision.load(Ordering::Acquire);
        return Ok(AccountScopeSwitchResult {
            changed: false,
            revision,
            tenant_id: current.tenant_id.clone(),
            user_hash: current.user_hash.clone(),
            scope_token: AccountScopeToken::from_snapshot(&current, revision),
        });
    }

    state
        .account_scope_phase
        .store(AccountScopePhase::WriteFrozen as u8, Ordering::Release);
    let revision = state.account_scope_revision.fetch_add(1, Ordering::AcqRel) + 1;
    // 等锁耗时日志（0003）：只记锁名与毫秒数，锁顺序不变。
    let _account_write_drain = timed_lock(
        lock_name::ACCOUNT_SCOPE_WRITE,
        state.account_scope_write_lock.write(),
    )
    .await;
    // Drain account-scoped chat writes. Commands validate their token after taking this lock,
    // so waiters that belonged to the previous generation cannot reopen the new database.
    let _chat_write_drain = timed_lock(
        lock_name::CONVERSATIONS_INDEX,
        state.conversations_index_lock.lock(),
    )
    .await;
    let _task_write_drain = timed_lock(lock_name::TASK_INDEX, state.task_index_lock.lock()).await;
    // 各窗口登记的是旧账号的项目与对话；其它窗口收到 ACCOUNT_SCOPE_CHANGED 后重载并重新登记。
    // 主题窗口图标属于旧账号：还原默认图标（任务栏、托盘一起）；插件窗口关登录闸门（见 `account_switch_gui`）。
    #[cfg(feature = "gui")]
    reset_window_state();

    state
        .account_scope_phase
        .store(AccountScopePhase::Switching as u8, Ordering::Release);

    // teardown 顺序是账号隔离协议的一部分；禁止并行化。
    let mut teardown_error = None;
    if let Err(error) = state.plugin_scheduler.pause_and_release() {
        teardown_error.get_or_insert_with(|| switch_error("scheduler.pause", error));
    }
    let stream_slots = state.stream_abort.write().await.cancel_all();
    for slot in stream_slots {
        if !crate::commands::agent::abort::abort_slot(slot).await {
            teardown_error.get_or_insert_with(|| switch_error("streams", "等待旧流退出超时"));
        }
    }
    state.terminal.kill_all().await;
    // MCP 子进程带着旧账号的密钥环境变量与工作目录，必须在作用域发布前全部关掉。
    state.mcp.stop_all().await;
    // Edge 实例持有旧账号登录态且 profile 随作用域解析：切换前收干净，免得泄露或成孤儿进程。
    crate::agent_browser::shutdown_all(&state.agent_browser).await;
    #[cfg(feature = "gui")]
    if let Err(error) = close_embedded_browser_tabs().await {
        teardown_error.get_or_insert_with(|| switch_error("browser_tabs", error));
    }
    state.remote.disconnect_all().await;
    state.channel.teardown_account_scope().await;
    state.plugin_events.clear();
    state.plugin_manager.stop_all().await;
    if let Some(error) = crate::commands::plugins::purge_preview_for_account_switch(state).await {
        teardown_error.get_or_insert_with(|| switch_error("plugin_studio", error));
    }
    state.plugin_studio.revoke().await;
    state.worker_broker.clear_sessions().await;
    state.plugin_oauth.teardown_account_scope().await;
    state
        .credential_broker
        .rebind_account_scope(&preview.user_id, &preview.auth_tenant_id)
        .await;
    if let Err(error) = state.ai_runtime.clear_sessions().await {
        teardown_error.get_or_insert_with(|| switch_error("ai", error));
    }
    state.plugin_workspace.clear_sessions();
    state.stop_skill_runtime(&current).await;
    crate::security::approval_ticket::clear_all();

    let _sidecar_lifecycle = timed_lock(
        lock_name::SIDECAR_LIFECYCLE,
        state.sidecar_lifecycle_lock.lock(),
    )
    .await;
    if let Some(mut manager) = state.sidecar_manager.write().await.take() {
        manager.stop().await;
    }
    *state.sidecar_generation.write().await = None;
    if let Some(error) = teardown_error {
        return Err(error);
    }

    // 在发布 AccountScope 前完整准备新账号的落盘与安全边界。
    let target =
        super::account_scope::resolve_startup_account_scope(&state.auth, &state.config_dir)
            .map_err(|error| switch_error("prepare.scope", error))?;
    let format_probes =
        crate::storage::launch_integrity::preflight(&state.config_dir, &target.user_root)
            .map_err(|error| switch_error("prepare.integrity", error))?;
    std::fs::create_dir_all(&target.user_root)
        .map_err(|error| switch_error("prepare.root", error))?;
    if !target
        .user_root
        .join(crate::storage::db::USER_DB_FILE)
        .exists()
    {
        crate::storage::reset::initialize_databases(&state.config_dir, &target.user_root)
            .map_err(|error| switch_error("prepare.db", error))?;
    }
    let conversations_dir = super::initialize::ensure_user_root_layout(&target.user_root)
        .map_err(|error| switch_error("prepare.layout", error))?;
    crate::git_worktree::hydrate_sessions(&target.user_root);
    {
        let user_root = target.user_root.clone();
        crate::runtime::spawn_background(async move {
            crate::storage::workspace_reconcile::resume_pending_relocations(&user_root).await;
            crate::git_worktree::sandbox::recover(&user_root).await;
        });
    }
    let next_config = UserConfig::load_strict(&target.user_root)
        .map_err(|error| switch_error("prepare.config", error))?;
    crate::storage::launch_integrity::record_successful_launch(
        &state.config_dir,
        &target,
        format_probes,
        env!("CARGO_PKG_VERSION"),
    )
    .map_err(|error| switch_error("prepare.integrity_baseline", error))?;
    if next_config.setup_completed {
        if let Err(error) = next_config.ensure_directories(&target.user_root) {
            if error.starts_with("KNOWLEDGE_BASE_UNAVAILABLE:")
                || error.starts_with("PLUGIN_DATA_UNAVAILABLE:")
            {
                tracing::warn!(error = %error, "account external directory is unavailable");
            } else {
                return Err(switch_error("prepare.config", error));
            }
        }
    }
    let mut next_guard =
        FileSecurityGuard::new(&next_config, &target.user_root, &conversations_dir);
    if let Ok(runtime) =
        crate::storage::workspace_runtime::WorkspaceRuntime::load(&target.user_root)
    {
        crate::storage::workspace_runtime::apply_workspace_to_guard(&mut next_guard, &runtime);
    }

    state.account_scope.replace(target.clone());
    // agent 浏览器的设置 / 保管箱根目录随账号改绑，并清空旧账号的内嵌标签记录。
    state
        .agent_browser
        .write()
        .await
        .rebind_account(target.user_root.clone());
    *state.user_config.write().await = next_config.clone();
    *state.fs_guard.write().await = next_guard;

    state
        .channel
        .lifecycle
        .set_enabled(next_config.channel_config.enabled)
        .await;
    state.channel.rebind_account_scope().await;
    state
        .skill_install
        .rebind_account_scope(
            target.user_hash.clone(),
            target.user_root.clone(),
            target.user_root.join(super::paths::SKILLS),
            target.user_root.join(super::paths::CACHE),
        )
        .await;
    state.ai_runtime.spawn_orphan_cleanup();
    crate::commands::file_manager::cloud_open::spawn_prune_stale(target.user_root.clone());
    // 旧账号打开的 HTML 脚本预览立刻失效，页面重开时按新账号的 fs_guard 重新判定。
    crate::html_preview::sessions().clear();
    crate::commands::plugins::sync_builtin_and_sweep_preview(state).await;
    state.plugin_events.wake();
    // 对话安全档按账号隔离：重载缓存并广播一次 imported（契约 §9.1）。
    crate::thread_safety::on_account_switched(state).await;

    let lifecycle = crate::commands::sidecar::restart_sidecar(state).await;
    if !matches!(lifecycle, SidecarLifecycle::Ready { .. }) {
        return Err(match lifecycle {
            SidecarLifecycle::Failed { message, .. } => switch_error("sidecar", message),
            SidecarLifecycle::Unknown => switch_error("sidecar", "启动结果未知"),
            SidecarLifecycle::Restarting { .. } => switch_error("sidecar", "正在自动重启"),
            SidecarLifecycle::Ready { .. } => unreachable!(),
        });
    }
    if let Err(error) = state.plugin_scheduler.resume() {
        return Err(switch_error("scheduler.resume", error));
    }

    state
        .account_scope_phase
        .store(AccountScopePhase::Idle as u8, Ordering::Release);
    Ok(AccountScopeSwitchResult {
        changed: true,
        revision,
        tenant_id: target.tenant_id.clone(),
        user_hash: target.user_hash.clone(),
        scope_token: AccountScopeToken::from_snapshot(&target, revision),
    })
}

#[cfg(test)]
mod tests {
    use super::switch_error;

    #[test]
    fn switch_error_exposes_failed_stage_as_details_key() {
        let error = switch_error("sidecar", "启动结果未知");
        assert_eq!(
            error.code,
            crate::commands::app_identity::codes::SCOPE_SWITCH_FAILED
        );
        let details = error.details.expect("details");
        assert_eq!(details.key.as_deref(), Some("sidecar"));
    }
}
