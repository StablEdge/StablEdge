//! sidecar scope 推送的载荷构造、按 sidecar 代际的已推摘要缓存与切换去重。
//!
//! - 每次**成功**推送（启动 `post_sidecar_init`、`SCOPE_NOT_PUSHED` 补推、账号/存储变更、
//!   项目切换）都把载荷摘要记到该代际名下；推送失败清掉该代际的记录。
//! - 项目 / 对话切换走 [`push_scope_if_changed`]：先去抖（只推连续调用里的最后一次），
//!   再与已推摘要比对，相同就跳过——sidecar 每收一次 scope 都会重挂 skills watcher，
//!   内容没变的重复推送纯属浪费。内容变了照常推。
//! - 启动、补推仍走无条件的 [`super::push_scope_to_sidecar`]，不受本缓存短路。

use crate::security::{redaction::redact_display, UserConfig};
use crate::state::paths;
use crate::state::types::ScopeIdentity;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::RwLock;

/// 切换去抖：窗口内的连续切换只推最后一次。比前端切换动画短，用户感知不到。
pub(crate) const SCOPE_PUSH_DEBOUNCE: Duration = Duration::from_millis(120);
/// scope 推送 HTTP 超时（与 sidecar 后置初始化同口径）。
pub(crate) const SCOPE_PUSH_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
const SCOPE_ROUTE: &str = "/api/v1/settings/scope";

#[derive(Default)]
struct ScopeEntry {
    /// 最近一次成功推送的载荷摘要与对应用户目录；`None` = 未推过或上次失败。
    pushed: Option<(String, PathBuf)>,
    /// 去抖票号：每次切换请求 +1，睡醒后票号没变的那次才是"最后一次"。
    debounce_ticket: u64,
}

fn entries() -> &'static Mutex<HashMap<u64, ScopeEntry>> {
    static ENTRIES: OnceLock<Mutex<HashMap<u64, ScopeEntry>>> = OnceLock::new();
    ENTRIES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_entry<T>(generation: u64, f: impl FnOnce(&mut ScopeEntry) -> T) -> T {
    let mut map = entries()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(map.entry(generation).or_default())
}

/// 该代际最近一次成功推送时的用户目录（延迟任务据此判断账号是否已切走）。
pub(crate) fn pushed_user_root(generation: u64) -> Option<PathBuf> {
    with_entry(generation, |entry| {
        entry.pushed.as_ref().map(|(_, root)| root.clone())
    })
}

/// 构造 scope 载荷。**P4-1 契约**：顶层 `identity = { tenant_id, user_id, department_id }`；
/// 旧 sidecar 收到未知字段会被 Pydantic 默认 `extra="ignore"` 忽略。
pub(crate) async fn scope_payload(
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> serde_json::Value {
    let (kb_path, prompt_overrides) = {
        let cfg = user_config.read().await;
        (
            cfg.knowledge_base_path.to_string_lossy().to_string(),
            cfg.all_prompt_overrides(),
        )
    };
    let workspace_root = crate::storage::workspace_runtime::WorkspaceRuntime::load(user_root)
        .ok()
        .and_then(|rt| rt.workspace_root())
        .map(|root| root.to_string_lossy().to_string())
        .unwrap_or_default();
    let dir = |segment: &str| user_root.join(segment).to_string_lossy().to_string();
    serde_json::json!({
        "user_root": user_root.to_string_lossy().to_string(),
        "conversations_dir": dir(paths::CONVERSATIONS),
        "skills_dir": dir(paths::SKILLS),
        "cache_dir": dir(paths::CACHE),
        "knowledge_base_path": kb_path,
        "workspace_root": workspace_root,
        "prompt_overrides": prompt_overrides,
        "identity": {
            "tenant_id": identity.tenant_id,
            "user_id": identity.user_id,
            "department_id": identity.department_id,
        },
    })
}

/// 载荷摘要：`serde_json` 开了 `preserve_order`，同内容同构造顺序 → 同串。
pub(crate) fn payload_digest(payload: &serde_json::Value) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(payload.to_string().as_bytes()))
}

/// 无条件推送并更新该代际的已推记录（成功记摘要，失败清空）。
pub(crate) async fn post_scope(
    generation: u64,
    user_root: &Path,
    payload: serde_json::Value,
) -> Result<(), String> {
    let digest = payload_digest(&payload);
    let result = send(generation, user_root, &payload).await;
    with_entry(generation, |entry| {
        entry.pushed = result
            .as_ref()
            .ok()
            .map(|_| (digest, user_root.to_path_buf()));
    });
    result
}

async fn send(
    generation: u64,
    user_root: &Path,
    payload: &serde_json::Value,
) -> Result<(), String> {
    // 经私有管道钉在该代际上：代际已换时回错，不会把旧账号的 scope 推给新进程。
    let client =
        crate::sidecar::SidecarHttp::with_timeout(SCOPE_PUSH_HTTP_TIMEOUT).pinned(generation);
    tracing::info!(
        "Pushing scope to sidecar: user_root={}",
        redact_display(user_root.display())
    );
    // **评审 §2 修正（第二轮）**：发送本身不会把 4xx/5xx 当成错误，
    // 必须手动 `error_for_status()`，否则 sidecar 在 scope 校验失败时返回
    // 的 500 会被当成推送成功，继续触发"假 ready"。
    client
        .post(SCOPE_ROUTE)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("Failed to push scope (transport): {}", e))?
        .error_for_status()
        .map_err(|e| format!("Failed to push scope (non-2xx): {}", e))?;
    Ok(())
}

/// 切换触发的 scope 同步结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ScopeSyncOutcome {
    Pushed,
    /// 与该代际最近一次成功推送的内容相同，未发请求。
    Unchanged,
    /// 去抖窗口内又来了新的切换，本次让位给最后一次。
    Superseded,
}

/// 项目 / 对话切换用：去抖 + 内容比对后才推。
pub(crate) async fn push_scope_if_changed(
    generation: u64,
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> Result<ScopeSyncOutcome, String> {
    push_scope_if_changed_after(
        SCOPE_PUSH_DEBOUNCE,
        generation,
        user_config,
        user_root,
        identity,
    )
    .await
}

async fn push_scope_if_changed_after(
    debounce: Duration,
    generation: u64,
    user_config: &Arc<RwLock<UserConfig>>,
    user_root: &Path,
    identity: &ScopeIdentity,
) -> Result<ScopeSyncOutcome, String> {
    let ticket = with_entry(generation, |entry| {
        entry.debounce_ticket = entry.debounce_ticket.wrapping_add(1);
        entry.debounce_ticket
    });
    tokio::time::sleep(debounce).await;
    if with_entry(generation, |entry| entry.debounce_ticket) != ticket {
        return Ok(ScopeSyncOutcome::Superseded);
    }
    let payload = scope_payload(user_config, user_root, identity).await;
    let digest = payload_digest(&payload);
    let unchanged = with_entry(generation, |entry| {
        entry
            .pushed
            .as_ref()
            .is_some_and(|(pushed, _)| *pushed == digest)
    });
    if unchanged {
        return Ok(ScopeSyncOutcome::Unchanged);
    }
    post_scope(generation, user_root, payload).await?;
    Ok(ScopeSyncOutcome::Pushed)
}

#[cfg(test)]
#[path = "sidecar_scope_cache_tests.rs"]
mod tests;
