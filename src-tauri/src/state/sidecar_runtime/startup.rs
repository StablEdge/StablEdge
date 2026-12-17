//! sidecar 启动编排：spawn + 启动重试 + 后置初始化，全程经 lifecycle helper 写状态。

use super::scope_push::push_scope_to_sidecar_with_retry;
use crate::security::UserConfig;
use crate::sidecar::command::Launch;
use crate::sidecar::SidecarManager;
use crate::state::lifecycle::{emit_sidecar_failed, emit_sidecar_ready, set_lifecycle_snapshot};
use crate::state::sidecar_lifecycle::SidecarLifecycle;
use crate::state::types::ScopeIdentity;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU32;
use std::sync::Arc;
use tokio::sync::RwLock;

pub(super) const SIDECAR_START_MAX_ATTEMPTS: u8 = 2;

/// sidecar 后置初始化致命错误。
///
/// **契约对齐**（见 `state::sidecar_lifecycle` 的模块注释）：只有
/// `push_scope_to_sidecar` 失败（transport 或非 2xx 响应）视为致命——scope
/// 缺失会让 sidecar 彻底不知道用户目录，前端不应看到 `Ready`。其他后置步骤
/// （`/api/v1/skills/reload`、`pull_sidecar_skills_to_db`）保留为 `tracing::warn!`
/// 降级，不构造本结构体。若新增致命步骤，同步在
/// `sidecar_lifecycle.rs` 的模块注释与 `docs/events.md` §2.3 登记。
pub(super) struct PostInitError {
    code: &'static str,
    message: String,
}

/// sidecar 启动器的「全部依赖手柄汇总」。
///
/// 历史上 [`start_sidecar_runtime`] 以 8 个位置参数承载这些 `Arc` 句柄；新增
/// 第 9 项（`sidecar_pid`，自保护用）后按既定纪律收敛为本 struct，避免参数
/// 列表继续膨胀（`clippy::too_many_arguments`）与调用点位置漂移。两处调用点
/// （`state::initialize` / `commands::sidecar`）各自具名构造，字段全必填。事件与 `AppState`
/// 经宿主接口取，不再带 tauri 句柄（方案 C 1c）。
pub struct SidecarStartContext {
    pub sidecar_generation: Arc<RwLock<Option<u64>>>,
    pub sidecar_mgr_handle: Arc<RwLock<Option<SidecarManager>>>,
    pub lifecycle_handle: Arc<RwLock<SidecarLifecycle>>,
    pub user_config: Arc<RwLock<UserConfig>>,
    pub user_root: PathBuf,
    pub security_port: u16,
    pub identity: ScopeIdentity,
    /// 与 Security Gateway 共享的 Sidecar 自身 PID holder（`0` = 未就绪）；
    /// 透传给 [`SidecarManager::new`]，spawn 后写入、stop/Drop 清零。
    pub sidecar_pid: Arc<AtomicU32>,
    pub plugin_broker_token: Arc<String>,
    /// 崩溃后自动重启的第几次；`None` = 冷启动或手动重启。自动重启期间生命周期停在
    /// `Restarting`，不回退到 `Unknown`：后者会让前端卸掉主界面显示启动画面。
    pub restart_attempt: Option<u32>,
}

pub async fn start_sidecar_runtime(ctx: SidecarStartContext) -> SidecarLifecycle {
    let SidecarStartContext {
        sidecar_generation,
        sidecar_mgr_handle,
        lifecycle_handle,
        user_config,
        user_root,
        security_port,
        identity,
        sidecar_pid,
        plugin_broker_token,
        restart_attempt,
    } = ctx;

    // 评审 §1 修正：经 helper 重置，让 crash 全局缓存同步回退到 `Unknown`，
    // 避免"上一次 Ready -> 主动重启 -> 重启期间 panic"时报告里仍带着旧
    // 的 `Ready { generation }`。
    let pending =
        restart_attempt.map_or_else(SidecarLifecycle::unknown, SidecarLifecycle::restarting);
    set_lifecycle_snapshot(&lifecycle_handle, pending).await;

    let extra_env = crate::me_core::prepare_sidecar(&user_root);
    let mut attempt = 1;
    loop {
        let mut manager = SidecarManager::new(sidecar_generation.clone(), sidecar_pid.clone())
            .with_crash_hook(super::auto_restart::hook());
        let launch = Launch {
            security_port,
            plugin_broker_token: plugin_broker_token.as_str(),
            extra_env: &extra_env,
        };
        match manager.start(&launch).await {
            Ok(generation) => {
                tracing::info!("Python sidecar started, generation {}", generation);
                *sidecar_mgr_handle.write().await = Some(manager);
                match post_sidecar_init(generation, &user_config, &user_root, &identity).await {
                    Ok(()) => {
                        // 放在 Ready 之前：前端一收到 Ready 就会读指派，读到空表会当成没配置。
                        crate::commands::agent::model_assignments_store::restore_on_sidecar_start(
                            generation, &user_root,
                        )
                        .await;
                        // 兜底链以宿主为准（图形版迁移后），同样在 Ready 之前推回去。
                        crate::commands::agent::fallback_models_store::restore_on_sidecar_start(
                            generation, &user_root,
                        )
                        .await;
                        emit_sidecar_ready(&lifecycle_handle, generation).await;
                        // 企业 managed 集合由 Host 直接从本地表重推，不等前端 lifecycle effect；
                        // 只读 user.db、不访问 UB，离线也能让 Sidecar 重新挂上 sealed 条目。只属于团队版。
                        #[cfg(not(feature = "me"))]
                        if let Some(state) = crate::host::try_app_state() {
                            crate::enterprise_skills::sidecar_push::repush_from_local(
                                state, generation,
                            )
                            .await;
                        }
                        // 阶段 D：Sidecar 就绪后 skills.db 才稳定，去抖后对账本机非内置 Skill 清单（团队版）。
                        #[cfg(not(feature = "me"))]
                        crate::enterprise_skills::inventory::schedule_event_via_host();
                    }
                    Err(err) => {
                        tracing::error!("Sidecar post-init failed ({}): {}", err.code, err.message);
                        let manager_to_stop = {
                            let mut slot = sidecar_mgr_handle.write().await;
                            slot.take()
                        };
                        if let Some(mut manager) = manager_to_stop {
                            manager.stop().await;
                        }
                        emit_sidecar_failed(&lifecycle_handle, err.code, err.message, true).await;
                    }
                }
                break;
            }
            Err(e) => {
                tracing::warn!(
                    "Sidecar start attempt {} failed: {} ({})",
                    attempt,
                    e.message,
                    e.code
                );
                if e.should_retry_start() && attempt < SIDECAR_START_MAX_ATTEMPTS {
                    if manager.is_running() {
                        manager.stop().await;
                    }
                    attempt += 1;
                    continue;
                }
                if manager.is_running() {
                    manager.stop().await;
                }
                emit_sidecar_failed(&lifecycle_handle, e.code, e.message, e.retryable).await;
                break;
            }
        }
    }

    // 绑定到具名变量：`lifecycle_handle` 现为 `ctx` 解构出的局部，若直接把
    // `.read().await.clone()` 作为块尾表达式，临时 `RwLockReadGuard` 会在局部
    // 之后析构，触发借用超期（E0597）。
    let snapshot = lifecycle_handle.read().await.clone();
    snapshot
}

/// sidecar 后置初始化。
///
/// 返回 `Ok(())` 表示满足 `Ready` 契约（见 `state::sidecar_lifecycle` 模块
/// 注释）：sidecar 管道握手完成 **且** scope 推送成功（2xx）。
///
/// 返回 `Err(PostInitError)` 表示 **scope 推送这一致命步骤** 失败——无论
/// transport 失败还是非 2xx 响应都走这里，调用方应把 lifecycle 写 `Failed`
/// 并 emit `sidecar_failed`。
///
/// `/api/v1/skills/reload` 与 `pull_sidecar_skills_to_db` 属降级项：失败只
/// warning，不阻塞 ready；前端若依赖技能集合应走 `EVENT.UI.SKILLS_CHANGED`
/// 单独感知，不占用 sidecar 生命周期信道。
pub(super) async fn post_sidecar_init(
    generation: u64,
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> Result<(), PostInitError> {
    if let Err(e) =
        push_scope_to_sidecar_with_retry(generation, user_config, user_root, identity).await
    {
        return Err(PostInitError {
            code: "SIDECAR_POST_INIT_FAILED",
            message: e,
        });
    }

    // 停用名单 / reload / sync 都是**降级项**：失败只 warn，仍进入 `Ready`。
    // 名单先于首轮 reload 且在 `Ready` 之前推：sidecar `register` 时就套用，
    // 前端能发 Agent 请求时停用的 Skill 已不在目录里（宿主 DB 是唯一真相源）。
    // reload 的失败判定覆盖 transport 与非 2xx（见 `post_sidecar_reload`）。
    crate::commands::skills::enabled_state::sync_disabled_to_sidecar(generation, user_root).await;
    if let Err(e) = crate::commands::skills::sidecar_pull::post_sidecar_reload(generation).await {
        tracing::warn!("Failed to reload skills: {}", e);
    }

    crate::state::sidecar_skill_sync::schedule_startup_skill_sync(
        generation,
        user_root.to_path_buf(),
    );
    Ok(())
}
