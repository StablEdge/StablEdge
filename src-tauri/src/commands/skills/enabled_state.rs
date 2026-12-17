//! 宿主 → sidecar 批量推送 Skill 启用状态（`PUT /api/v1/skills/enabled-state`）。
//!
//! `user.db` 的 `skill_registry.enabled` 是启停的唯一真相源。sidecar 只在内存里记一份
//! 停用名单，`register` 时套用，所以它自己的 reload（watcher、文件工具）不会把停用的
//! Skill 放回 Agent 目录；但 sidecar 进程重启后名单为空，需要宿主整批重推：
//!
//! - sidecar 就绪：`state::sidecar_runtime::post_sidecar_init` 在 scope 推送之后、
//!   首轮 reload 之前推，`Ready` 前生效；
//! - 宿主主动 reload：[`super::sidecar_pull::reload_sidecar_skills`] 在 POST reload 前推。
//!
//! 推送是**降级项**：失败只 `WARN`，按 [`PUSH_MAX_ATTEMPTS`] 重试，不阻塞启动或安装事务。
//!
//! 请求体（字段一经发布不再改，Skill 合集整组启停复用 `mode = "patch"`）：
//! `{ "mode": "replace" | "patch", "disabled": [name...], "enabled": [name...] }`。

use crate::commands::skills::db::{list_skills, SkillRow};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// sidecar 批量启用状态路由（与 `python/app/skills/constants.py` 对齐）。
pub(crate) const SIDECAR_SKILL_ENABLED_STATE_PATH: &str = "/api/v1/skills/enabled-state";
/// 整集替换：`disabled` 是完整停用名单。
pub(crate) const ENABLED_STATE_MODE_REPLACE: &str = "replace";
/// 增量：只改 `disabled` / `enabled` 里列出的名字，其余保持 sidecar 现状。Skill 合集整组启停
/// 使用（`security::skill_install::bundle_notify`）；DB 之外的状态不会被冲掉。
pub(crate) const ENABLED_STATE_MODE_PATCH: &str = "patch";
pub(crate) const PUSH_MAX_ATTEMPTS: u8 = 3;
pub(crate) const PUSH_RETRY_BASE_DELAY_MS: u64 = 200;
const PUSH_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

/// 从注册表行里取停用名单（去重、排序，便于日志和测试比对）。
pub(crate) fn disabled_skill_names(rows: &[SkillRow]) -> Vec<String> {
    let mut names: Vec<String> = rows
        .iter()
        .filter(|row| !row.enabled && !row.name.trim().is_empty())
        .map(|row| row.name.clone())
        .collect();
    names.sort();
    names.dedup();
    names
}

/// 构造请求体。`mode = replace` 时 `enabled` 恒为空。
pub(crate) fn enabled_state_payload(
    mode: &str,
    disabled: &[String],
    enabled: &[String],
) -> serde_json::Value {
    serde_json::json!({ "mode": mode, "disabled": disabled, "enabled": enabled })
}

/// 读 `user.db` 的停用名单（同步 IO，调用方放阻塞线程）。
pub(crate) fn load_disabled_skill_names(user_root: &Path) -> Result<Vec<String>, String> {
    list_skills(user_root).map(|rows| disabled_skill_names(&rows))
}

/// 单次推送；transport 失败、非 2xx、信封 `success=false` 都算失败。
pub(crate) async fn put_enabled_state(
    generation: u64,
    payload: &serde_json::Value,
) -> Result<(), String> {
    let client = crate::sidecar::SidecarHttp::with_timeout(PUSH_HTTP_TIMEOUT).pinned(generation);
    let body: serde_json::Value = client
        .put(SIDECAR_SKILL_ENABLED_STATE_PATH)
        .json(payload)
        .send()
        .await
        .map_err(|e| format!("enabled-state (transport): {e}"))?
        .error_for_status()
        .map_err(|e| format!("enabled-state (non-2xx): {e}"))?
        .json()
        .await
        .map_err(|e| format!("enabled-state (parse): {e}"))?;
    if body.get("success").and_then(|v| v.as_bool()) == Some(true) {
        return Ok(());
    }
    let error = body.get("error").and_then(|v| v.as_str()).unwrap_or("");
    Err(format!("enabled-state rejected: {error}"))
}

/// 带指数退避的推送，返回最后一次错误。
pub(crate) async fn put_enabled_state_with_retry(
    generation: u64,
    payload: &serde_json::Value,
) -> Result<(), String> {
    let mut last_error = String::new();
    for attempt in 1..=PUSH_MAX_ATTEMPTS {
        match put_enabled_state(generation, payload).await {
            Ok(()) => return Ok(()),
            Err(e) => last_error = e,
        }
        if attempt < PUSH_MAX_ATTEMPTS {
            let delay = PUSH_RETRY_BASE_DELAY_MS * (1_u64 << (attempt - 1));
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
    }
    Err(last_error)
}

/// 读库并整批推送停用名单（replace），返回推送的名单长度。
pub(crate) async fn push_disabled_from_db(
    generation: u64,
    user_root: &Path,
) -> Result<usize, String> {
    let root: PathBuf = user_root.to_path_buf();
    let disabled = tokio::task::spawn_blocking(move || load_disabled_skill_names(&root))
        .await
        .map_err(|e| format!("load disabled skills: blocking task failed: {e}"))??;
    let payload = enabled_state_payload(ENABLED_STATE_MODE_REPLACE, &disabled, &[]);
    put_enabled_state_with_retry(generation, &payload).await?;
    Ok(disabled.len())
}

/// 降级入口：失败只 `WARN`，不向调用方传播。
pub(crate) async fn sync_disabled_to_sidecar(generation: u64, user_root: &Path) {
    match push_disabled_from_db(generation, user_root).await {
        Ok(count) => tracing::info!("Pushed {} disabled skills to sidecar", count),
        Err(e) => tracing::warn!(
            "Failed to push disabled skills to sidecar after {} attempts: {}",
            PUSH_MAX_ATTEMPTS,
            e
        ),
    }
}

#[cfg(test)]
#[path = "enabled_state_tests.rs"]
pub(crate) mod tests;
