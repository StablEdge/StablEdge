//! `AppState` 构造与一级目录布局准备。
//!
//! 包含：
//! - `AppState::initialize_on`：同步构造并经 [`StateHost`] 注册 state、起 security gateway
//!   与 sidecar 启动后台任务（不碰 tauri；图形版入口 `AppState::initialize` 在
//!   `initialize_gui.rs`，纯终端宿主入口在 `host::headless`）；
//! - [`ensure_user_root_layout`]：辅助拼装（网关端口挑选见 [`super::gateway_ports`]）；
//! - `migrate_legacy_to_container`：v1 扁平 conversations 布局到容器布局的一次性迁移。

use super::state_host::StateHost;
use crate::security::{ApiKeyStore, AuthManager, FileSecurityGuard, UserConfig};
use crate::sidecar::{SidecarManager, SidecarStartError};
use crate::state::account_scope::resolve_startup_account_scope;
use crate::state::gateway_ports::pick_gateway_ports;
use crate::state::lifecycle::emit_sidecar_failed;
use crate::state::migrate_v1_v2::migrate_legacy_to_container;
use crate::state::sidecar_lifecycle::SidecarLifecycle;
use crate::state::sidecar_runtime::{start_sidecar_runtime, SidecarStartContext};
use crate::state::types::{AppState, ScopeIdentity};
use crate::storage::data_root;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64};
use std::sync::Arc;
use tokio::sync::RwLock;

mod layout;
mod startup;
pub(crate) use layout::ensure_user_root_layout;
use startup as phase;

impl AppState {
    /// **同步**完成 state 构造，经 `host` 注册，再起依赖它的后台任务。
    ///
    /// 不依赖 tauri：图形版经 `AppState::initialize`（`initialize_gui.rs`，同步与 spawn 入口
    /// 的不变量写在那里）调进来，纯终端宿主经 `host::headless` 调进来。所有后台任务统一走
    /// `crate::runtime::spawn_background`，**不得**直接写 `tokio::spawn`。
    pub(crate) fn initialize_on(
        host: &dyn StateHost,
        config_dir_override: Option<PathBuf>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let config_dir = config_dir_override.unwrap_or_else(data_root::config_dir);
        let mut watch = startup::InitWatch::start();
        std::fs::create_dir_all(&config_dir)?;

        let auth = Arc::new(AuthManager::new(config_dir.clone()));
        auth.ensure_default_account()
            .map_err(|e| format!("Failed to init auth: {}", e))?;
        watch.lap(phase::PHASE_AUTH);
        let account_scope = resolve_startup_account_scope(&auth, &config_dir)?;
        let user_hash = account_scope.user_hash.clone();
        let user_root = account_scope.user_root.clone();
        let format_probes = crate::storage::launch_integrity::preflight(&config_dir, &user_root)?;
        let startup_scope = account_scope.clone();
        let identity_for_sync = ScopeIdentity {
            tenant_id: account_scope.tenant_id.clone(),
            user_id: account_scope.user_id.clone(),
            department_id: None,
        };
        let account_scope = Arc::new(crate::state::AccountScope::new(account_scope));
        std::fs::create_dir_all(&user_root)?;
        watch.lap(phase::PHASE_ACCOUNT_SCOPE);

        // **启动只建库，绝不在此销毁 live 数据。**
        //
        // 历史 bug：早期这里用 `needs_storage_reset()`（条件为
        // `preferences.json` 或 `conversations/index.json` 存在）来判定是否
        // 跑 `reset_user_storage_to_db()`。但当前 DB 化尚未完成——配置与会话
        // 仍以 JSON 为准（`preferences.json` 持有 `setup_completed`，会话索引
        // 在 conversations 目录）。这两者是**仍在使用的 live 存储**，不是
        // "遗留待迁移结构"。于是每次正常启动都会命中 reset → `purge_legacy_
        // json_layout()` 把 `preferences.json` 和 conversations 整个删掉，
        // 导致 `setup_completed` 丢失、每次重启都回到初始化向导且历史会话被清。
        //
        // 因此启动阶段只做幂等的"缺库则建库"；销毁式清理只允许经 Registry 驱动的
        // `storage_reset_current_user_data`（带预览哈希与 scope token）触发。
        if !user_root.join(crate::storage::db::USER_DB_FILE).exists() {
            crate::storage::reset::initialize_databases(&config_dir, &user_root)
                .map_err(|e| format!("initialize user.db failed: {e}"))?;
        }
        watch.lap(phase::PHASE_USER_DB);
        // 评审轮 8：一级目录创建单点化到 `ensure_user_root_layout`，与测试
        // 侧共用同一段生产代码；否则"真的在用 paths::* 常量"这件事只靠 diff
        // 盯，没有行为级回归保护。
        let conversations_dir = ensure_user_root_layout(&user_root)?;
        crate::git_worktree::hydrate_sessions(&user_root);
        {
            let user_root = user_root.clone();
            crate::runtime::spawn_background(async move {
                crate::storage::workspace_reconcile::resume_pending_relocations(&user_root).await;
                crate::git_worktree::recover_leftovers(&user_root).await;
                crate::git_worktree::sandbox::recover(&user_root).await;
            });
        }
        crate::commands::file_manager::cloud_open::spawn_prune_stale(user_root.clone());
        watch.lap(phase::PHASE_LAYOUT);
        // One-time migration from old flat structure to current importable legacy files.
        migrate_legacy_to_container(&config_dir, &user_root, &conversations_dir);
        watch.lap(phase::PHASE_LEGACY);
        // Load preferences from user.db (imports legacy preferences.json once if needed).
        let user_config = UserConfig::load_strict(&user_root)
            .map_err(|error| format!("STORAGE_SCHEMA_UNREADABLE: {error}"))?;
        watch.lap(phase::PHASE_USER_CONFIG);
        crate::storage::launch_integrity::record_successful_launch(
            &config_dir,
            &startup_scope,
            format_probes,
            env!("CARGO_PKG_VERSION"),
        )?;
        watch.lap(phase::PHASE_LAUNCH_RECORD);
        if user_config.setup_completed {
            if let Err(e) = user_config.ensure_directories(&user_root) {
                tracing::warn!("Failed to ensure directories: {}", e);
            }
        }
        let mut fs_guard_inner =
            FileSecurityGuard::new(&user_config, &user_root, &conversations_dir);
        if let Ok(runtime) = crate::storage::workspace_runtime::WorkspaceRuntime::load(&user_root) {
            crate::storage::workspace_runtime::apply_workspace_to_guard(
                &mut fs_guard_inner,
                &runtime,
            );
        }
        let fs_guard = Arc::new(RwLock::new(fs_guard_inner));
        watch.lap(phase::PHASE_FS_GUARD);

        // 宿主解析出的 resource 目录（含 bundled `python/` `node/` `git/`）；dev 下可能带 `\\?\`
        // verbatim 前缀，进 PATH / 命令行前必须剥掉（node / cmd 不认，见 `strip_verbatim_prefix`）。
        // 进程级再登记一份：CLI 检测在服务层拿不到 AppState（见 `runtime_path`）。
        let resource_dir = crate::runtime_bin::strip_verbatim_prefix(
            host.resource_dir().unwrap_or_else(|| config_dir.clone()),
        );
        crate::runtime_path::register_resource_dir(&resource_dir);
        let office_worker = Arc::new(crate::office_worker::OfficeWorkerManager::new(
            resource_dir.clone(),
        ));

        let keyring = Arc::new(ApiKeyStore::for_host(data_root::keyring_service(), &config_dir));
        if let Ok(registry) = crate::security::credential_registry::CredentialRegistry::for_scope(
            &account_scope.snapshot(),
        ) {
            if let Err(error) =
                registry.garbage_collect_legacy(&keyring, env!("CARGO_PKG_VERSION"), false)
            {
                tracing::warn!(%error, "credential legacy-key GC deferred");
            }
        }
        watch.lap(phase::PHASE_CREDENTIAL_GC);
        let gateway_ports =
            pick_gateway_ports().map_err(|e| format!("{}: {}", e.code, e.message))?;
        let security_port = gateway_ports.gateway;
        watch.lap(phase::PHASE_PORTS);

        let sidecar_generation = Arc::new(RwLock::new(None));
        let channel =
            super::channel_init::build(&resource_dir, account_scope.clone(), &user_config);
        let user_config_arc = Arc::new(RwLock::new(user_config));
        // Sidecar 自身 PID holder：网关与 SidecarManager 共享同一 `Arc`，
        // 初值 `0`（未就绪）。spawn 成功写入，stop/Drop 清零。
        let sidecar_pid = Arc::new(AtomicU32::new(0));
        let maintenance_active = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let account_scope_write_lock = Arc::new(tokio::sync::RwLock::new(()));
        let agent_browser = Arc::new(RwLock::new(
            crate::agent_browser::AgentBrowserState::for_account(account_scope.clone(), &fs_guard),
        ));
        // 常驻 terminal session 管理器：Security Gateway（agent）与 AppState
        // （前端 Tauri command / 用户 terminal）共享同一个 `Arc`。
        let terminal = Arc::new(crate::terminal::TerminalSessionManager::new(
            resource_dir.clone(),
            account_scope.clone(),
        ));

        // SSH 远程项目连接管理器：连接状态经 `ssh_connection_state` 事件推前端。
        // manager 自身不依赖具体 Runtime，事件通道以闭包注入（保持可单测）。
        let remote = Arc::new(crate::remote::ConnectionManager::new(
            account_scope.clone(),
            keyring.clone(),
        ));
        // SSH 终端后端从同一 ConnectionManager 取会话（每 profile 一条复用）。
        terminal.attach_remote(remote.clone());
        terminal.start_idle_sweeper();
        let plugin_manager = Arc::new(crate::plugin::manager::PluginManager::for_account_scope(
            account_scope.clone(),
            resource_dir.clone(),
        ));
        super::emitter_init::attach_host_emitters(&remote, &plugin_manager);
        let plugin_broker_token_handle = plugin_manager.broker_token();
        let worker_tokens = Arc::new(crate::plugin_worker::token::WorkerTokenBroker::default());
        let plugin_oauth = Arc::new(crate::plugin::oauth::PluginOAuthBroker::new(
            keyring.clone(),
            account_scope.clone(),
        ));
        let plugin_workspace = super::plugin_workspace_init::build(account_scope.clone());
        let global_worker = Arc::new(crate::global_worker::GlobalWorkerManager::new_scoped(
            account_scope.clone(),
            resource_dir.clone(),
            worker_tokens.clone(),
            keyring.clone(),
            plugin_oauth.clone(),
            plugin_workspace.clone(),
        ));
        let worker_broker = Arc::new(crate::plugin_worker::HostWorkerBroker::new_scoped(
            account_scope.clone(),
            global_worker.clone(),
            worker_tokens,
        ));
        let plugin_scheduler = crate::plugin_scheduler::PluginScheduler::new(
            account_scope.clone(),
            worker_broker.clone(),
        );
        let plugin_events = crate::plugin_events::PluginEventService::new(
            account_scope.clone(),
            worker_broker.clone(),
            keyring.clone(),
            plugin_oauth.clone(),
        );
        let worker_broker_for_startup = worker_broker.clone();
        let plugin_manager_for_startup = plugin_manager.clone();
        let plugin_resume = crate::plugin_resume::PluginResumeCoordinator::new(
            account_scope.clone(),
            plugin_manager.clone(),
            worker_broker.clone(),
            plugin_workspace.clone(),
            plugin_scheduler.clone(),
            plugin_events.clone(),
        );
        let ai_runtime =
            super::ai_runtime_init::build(account_scope.clone(), &resource_dir, &keyring);
        let sidecar_manager: Arc<RwLock<Option<SidecarManager>>> = Arc::new(RwLock::new(None));
        let skill_install = super::skill_install_init::build_skill_install_service(
            config_dir.clone(),
            user_hash.clone(),
            user_root.clone(),
            sidecar_generation.clone(),
        );
        let ss = super::skill_install_init::build_skill_scripts(&keyring, &account_scope, &auth);
        // 网关路由与 Tauri command 侧写同一张 `thread` 表，共享同一把锁。
        let conversations_index_lock = Arc::new(tokio::sync::Mutex::new(()));
        // 宿主权威凭据 broker。Sidecar 经 Security Gateway 的租约路由取凭据，因此
        // 二者必须共享同一实例——两份 broker 就等于又有了一个不同步的凭据副本。
        let credential_broker = Arc::new(crate::credentials::CredentialBroker::new(
            Arc::new(crate::credentials::UserBackendClient::new()),
            Arc::new(crate::credentials::KeyringSessionSink::new(
                keyring.clone(),
                account_scope.clone(),
                auth.clone(),
            )),
        ));
        // 本地 MCP：网关（sidecar）与 Tauri command（设置页）共享同一服务，子进程只有一份。
        let mcp = Arc::new(
            crate::mcp::McpService::new(keyring.clone(), account_scope.clone())
                .with_resource_dir(resource_dir.clone()),
        );
        mcp.spawn_idle_sweeper();
        let security_server = crate::security::server::SecurityServer::new(
            fs_guard.clone(),
            keyring.clone(),
            account_scope.clone(),
            resource_dir.clone(),
            sidecar_pid.clone(),
            agent_browser.clone(),
            office_worker.clone(),
            terminal.clone(),
            remote.clone(),
            plugin_workspace.clone(),
            worker_broker.clone(),
            skill_install.clone(),
            ss.service.clone(),
            plugin_broker_token_handle.clone(),
            conversations_index_lock.clone(),
            credential_broker.clone(),
            maintenance_active.clone(),
            account_scope_write_lock.clone(),
            mcp.clone(),
        );

        let sidecar_lifecycle = Arc::new(RwLock::new(SidecarLifecycle::unknown()));
        watch.lap(phase::PHASE_SERVICES);
        let state = AppState {
            account_scope,
            account_scope_switch_lock: Arc::new(tokio::sync::Mutex::new(())),
            account_scope_write_lock,
            account_scope_revision: AtomicU64::new(0),
            account_scope_phase: std::sync::atomic::AtomicU8::new(
                super::AccountScopePhase::Idle as u8,
            ),
            maintenance_active,
            fs_guard,
            keyring,
            plugin_oauth,
            auth: auth.clone(),
            user_config: user_config_arc.clone(),
            config_dir: config_dir.clone(),
            resource_dir: resource_dir.clone(),
            sidecar_generation: sidecar_generation.clone(),
            security_port,
            plugin_ui_port: gateway_ports.plugin_ui,
            credential_broker,
            stream_abort: Arc::new(RwLock::new(crate::state::StreamRegistry::default())),
            agent_browser: agent_browser.clone(),
            office_worker,
            plugin_manager: plugin_manager.clone(),
            global_worker,
            worker_broker,
            plugin_scheduler: plugin_scheduler.clone(),
            plugin_events: plugin_events.clone(),
            plugin_resume: plugin_resume.clone(),
            ai_runtime,
            plugin_workspace,
            plugin_studio: Arc::new(crate::plugin_studio::PluginStudioService::default()),
            channel,
            skill_install,
            #[cfg(not(feature = "me"))]
            enterprise_scripts: ss.vault,
            skill_script: ss.service,
            conversations_index_lock,
            task_index_lock: Arc::new(tokio::sync::Mutex::new(())),
            sidecar_manager: sidecar_manager.clone(),
            sidecar_lifecycle_lock: Arc::new(tokio::sync::Mutex::new(())),
            sidecar_lifecycle: sidecar_lifecycle.clone(),
            sidecar_pid: sidecar_pid.clone(),
            terminal,
            #[cfg(feature = "dictation")]
            voice_input: Arc::new(crate::commands::voice_input::VoiceInputManager::default()),
            remote,
            mcp,
        };

        // sidecar 启动任务要的生命周期锁：注册后 state 归宿主持有，先在这里拿一份。
        let lifecycle_lock = state.sidecar_lifecycle_lock.clone();
        // **评审 §1 修正**：注册（图形版 `manage`）挪到任何异步 spawn 之前。只有先注册，
        // `sidecar_lifecycle_state` 等 command 才能在 sidecar spawn 仍未完成时就响应前端的
        // "状态补读"；否则会复现"前端 listen 太晚错过 emit，而 command 又说查不到 state"的双重丢失。
        host.register(state);
        watch.lap(phase::PHASE_MANAGE);
        // 任务中心调度 / 对话定时 / CI/CD 跟踪（哪几条由宿主定，见 `StateHost`）。
        host.start_after_register();
        // 插件后台任务由 Host 持久化和唤醒；Worker 保持被动 RPC，不依赖 UI/Agent。
        plugin_scheduler.start();
        plugin_events.start();
        plugin_resume.start_clock_monitor(sidecar_generation.clone());
        // 企业 Skill 阶段 D 的清单周期对账已并入宿主统一同步 worker（`sync/worker.rs`），这里不再起定时器。
        startup::spawn_plugin_restore(plugin_manager_for_startup, worker_broker_for_startup);

        let (security_bind_tx, security_bind_rx) =
            tokio::sync::oneshot::channel::<Result<(), String>>();
        crate::runtime::spawn_background(async move {
            if let Err(e) = security_server
                .start_with_bind_signal(gateway_ports, security_bind_tx)
                .await
            {
                tracing::error!("Security server failed: {}", e);
            }
        });

        tracing::info!(
            "Security Gateway listening on 127.0.0.1:{} (plugin UI on 127.0.0.1:{})",
            security_port,
            gateway_ports.plugin_ui
        );

        let config_for_sync = user_config_arc;
        let user_root_for_sync = user_root.clone();
        let sec_port = security_port;
        let sidecar_mgr_handle = sidecar_manager.clone();
        let sidecar_generation_handle = sidecar_generation.clone();
        let sidecar_pid_handle = sidecar_pid.clone();
        let lifecycle_handle = sidecar_lifecycle;
        crate::runtime::spawn_background(async move {
            let _guard = lifecycle_lock.lock().await;
            match security_bind_rx.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    let err = SidecarStartError::security_server_bind_failed(format!(
                        "Security Gateway failed to bind port {sec_port}: {e}"
                    ));
                    emit_sidecar_failed(&lifecycle_handle, err.code, err.message, err.retryable)
                        .await;
                    return;
                }
                Err(_) => {
                    let err = SidecarStartError::security_server_bind_failed(
                        "Security Gateway bind result channel closed before startup",
                    );
                    emit_sidecar_failed(&lifecycle_handle, err.code, err.message, err.retryable)
                        .await;
                    return;
                }
            }
            start_sidecar_runtime(SidecarStartContext {
                sidecar_generation: sidecar_generation_handle,
                sidecar_mgr_handle,
                lifecycle_handle,
                user_config: config_for_sync,
                user_root: user_root_for_sync,
                security_port: sec_port,
                identity: identity_for_sync,
                sidecar_pid: sidecar_pid_handle,
                plugin_broker_token: plugin_broker_token_handle,
                restart_attempt: None,
            })
            .await;
        });
        watch.lap(phase::PHASE_BACKGROUND);
        watch.finish();
        Ok(())
    }
}
