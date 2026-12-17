//! sidecar scope 推送：启动期带退避的推送，以及 `SCOPE_NOT_PUSHED` 自愈补推。
//!
//! - [`push_scope_to_sidecar`]：无条件推一次 scope，失败原样返回。
//! - [`push_scope_to_sidecar_with_retry`]：启动后置初始化用的短退避重试版本。
//! - [`resync_sidecar_scope`]：sidecar 自述缺 scope 时的补推（单飞 + 冷却）。

use crate::security::UserConfig;
use crate::state::sidecar_scope_cache as scope_cache;
use crate::state::types::ScopeIdentity;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

pub(super) const SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS: u8 = 3;
pub(super) const SIDECAR_SCOPE_PUSH_RETRY_BASE_DELAY_MS: u64 = 200;

/// Push directory paths to sidecar. Called at init and whenever config changes.
///
/// **P4-1 契约扩展**：payload 顶层增加 `identity = { tenant_id, user_id,
/// department_id }`；旧 sidecar 收到未知字段会被 Pydantic 默认 `extra=
/// "ignore"` 忽略，不破坏向后兼容。
///
/// 无条件推送（启动 / 补推 / 账号与存储变更），成功后刷新该端口的已推摘要；载荷与
/// 发送见 [`crate::state::sidecar_scope_cache`]，切换去重走其 `push_scope_if_changed`。
pub async fn push_scope_to_sidecar(
    generation: u64,
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> Result<(), String> {
    let payload = scope_cache::scope_payload(user_config, user_root, identity).await;
    scope_cache::post_scope(generation, user_root, payload).await
}

/// 「sidecar 自述缺 scope」触发补推后的冷却窗口。
///
/// 打开设置页 / 知识库会并发打十几个 sidecar 请求，scope 缺失时它们会**同时**
/// 带回 `SCOPE_NOT_PUSHED`，不设窗口就变成一个请求推一次 scope（而 sidecar 侧
/// 每次收 scope 都会重挂 skills watcher）。另一类是补推治不好的合法未就绪态：
/// 用户没配知识库目录时 `kb_db_path` 恒缺，KB 页轮询会一直命中本路径。
///
/// 代价是「刚补推过 10 秒内又丢一次 scope」要等窗口过去才自愈——真实丢失来自
/// 宿主不知情的 sidecar 进程重启，与上一次补推间隔远大于本窗口，不构成实际问题。
const SCOPE_RESYNC_COOLDOWN: Duration = Duration::from_secs(10);

/// 最近一次成功补推的时刻。`Mutex` 同时充当单飞闸：并发的兄弟请求排在锁上，
/// 拿到锁时窗口内已有成功推送，直接复用结果而不再叠推。
fn scope_resync_gate() -> &'static tokio::sync::Mutex<Option<Instant>> {
    static GATE: OnceLock<tokio::sync::Mutex<Option<Instant>>> = OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(None))
}

/// sidecar 自述没有 scope 时补推一次，返回「是否可以重放原请求」。
///
/// **为什么需要它**：宿主只在 `post_sidecar_init` 里推一次 scope。sidecar 进程若
/// 在宿主不知情的情况下换过（dev 热重载、uvicorn worker 自愈重启——端口不变，
/// 宿主察觉不到），推进内存的路径与 identity 随旧进程消失，之后所有
/// `require_scope` 路由静默降级成 `SCOPE_NOT_PUSHED`：设置页开关点了没反应、
/// 知识库显示为空。宿主代发 sidecar JSON 请求的通道是唯一能看见这个错误的地方，
/// 所以自愈挂在那里，见 [`crate::commands::sidecar::sidecar_json_request`]。
///
/// **为什么不让 sidecar 自己持久化 scope**：违反"宿主是路径唯一可信来源、
/// sidecar 不保留任何默认"的硬约束（`docs/项目文件结构.md §7`）。
///
/// 重放安全性依赖一条约定：`SCOPE_NOT_PUSHED` 是**入口守卫**的拒绝
/// （`app/scope_guard.require_scope`），拒绝时业务副作用尚未发生。
pub async fn resync_sidecar_scope(
    generation: u64,
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> bool {
    let mut last_success = scope_resync_gate().lock().await;
    if last_success
        .map(|at| at.elapsed() < SCOPE_RESYNC_COOLDOWN)
        .unwrap_or(false)
    {
        return true;
    }

    match push_scope_to_sidecar(generation, user_config, user_root, identity).await {
        Ok(()) => {
            *last_success = Some(Instant::now());
            tracing::info!("Scope resynced to sidecar after SCOPE_NOT_PUSHED");
            // 丢 scope 意味着 sidecar 进程换过，内存里的停用名单也一起丢了；后台补推，
            // 不拖慢原请求重放。
            let root = user_root.to_path_buf();
            crate::runtime::spawn_background(async move {
                crate::commands::skills::enabled_state::sync_disabled_to_sidecar(generation, &root)
                    .await;
            });
            true
        }
        Err(e) => {
            tracing::warn!("Scope resync failed: {}", e);
            false
        }
    }
}

/// Push scope with a short exponential backoff.
///
/// The health probe and the first post-init request are separate connections. On Windows,
/// process startup, endpoint protection, or a loopback socket transition can therefore make
/// the health probe succeed while the immediately following scope request is briefly refused.
/// Keep the lifecycle in its startup path for those transient failures instead of requiring a
/// user-visible manual restart.
pub(super) async fn push_scope_to_sidecar_with_retry(
    generation: u64,
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> Result<(), String> {
    let mut last_error = String::new();

    for attempt in 1..=SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS {
        match push_scope_to_sidecar(generation, user_config, user_root, identity).await {
            Ok(()) => return Ok(()),
            Err(error) => {
                last_error = error;
                if attempt == SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS {
                    break;
                }

                let delay_ms = SIDECAR_SCOPE_PUSH_RETRY_BASE_DELAY_MS * (1_u64 << (attempt - 1));
                tracing::warn!(
                    "Scope push attempt {}/{} failed; retrying in {} ms: {}",
                    attempt,
                    SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS,
                    delay_ms,
                    last_error
                );
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
        }
    }

    Err(format!(
        "Scope push failed after {} attempts: {}",
        SIDECAR_SCOPE_PUSH_MAX_ATTEMPTS, last_error
    ))
}
