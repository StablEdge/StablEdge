//! CI/CD 对话的每轮上下文（方案 §13.2）。
//!
//! CI/CD 对话每次发消息时，宿主按对话绑定的仓库取一份 CI/CD 事实，随请求下发给 sidecar，
//! 写进 head 的 `cicd` 键。前端不参与，也就伪造不了。
//!
//! 取数要调平台接口：同一仓库在 `CONTEXT_TTL` 内复用上一次结果；整体限时 `CONTEXT_TIMEOUT`，
//! 出错或超时只带错误码，不阻塞发送。令牌不出宿主；日志片段与 `cicd` 工具是同一份脱敏结果。

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use serde_json::{json, Value};

use super::agent::{run_brief, status};
use super::codes;
use super::constants as c;
use super::service::{self, Ctx};
use super::types::{CicdRun, CicdRunState};
use crate::forge::types::{ForgeError, ForgeResult};

static CACHE: Mutex<BTreeMap<String, (Instant, Value)>> = Mutex::new(BTreeMap::new());

fn with_cache<T>(f: impl FnOnce(&mut BTreeMap<String, (Instant, Value)>) -> T) -> T {
    let mut guard = CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// 缓存里仍在有效期内的上下文。
pub(crate) fn cached_in(
    cache: &BTreeMap<String, (Instant, Value)>,
    repo_root: &str,
    now: Instant,
) -> Option<Value> {
    cache
        .get(repo_root)
        .filter(|(at, _)| now.saturating_duration_since(*at) < c::CONTEXT_TTL)
        .map(|(_, value)| value.clone())
}

/// 记下一次取数，顺带清掉过期条目（仓库数有限，不另设容量上限）。
pub(crate) fn remember_in(
    cache: &mut BTreeMap<String, (Instant, Value)>,
    repo_root: &str,
    now: Instant,
    value: &Value,
) {
    cache.retain(|_, (at, _)| now.saturating_duration_since(*at) < c::CONTEXT_TTL);
    cache.insert(repo_root.to_string(), (now, value.clone()));
}

fn error_json(error: &ForgeError) -> Value {
    json!({ "code": error.code, "message": error.message })
}

/// 最近几次运行里最新的一次失败运行。
pub(crate) fn latest_failed(runs: &[CicdRun]) -> Option<&CicdRun> {
    runs.iter()
        .take(c::CONTEXT_RECENT_RUNS)
        .find(|run| run.state == CicdRunState::Failed)
}

/// 失败运行里第一个失败任务的日志片段。
async fn failure_excerpt(ctx: &Ctx, repo_root: &Path, run: &CicdRun) -> ForgeResult<Value> {
    let detail = service::run_detail(ctx, repo_root, &run.id).await?;
    let Some(job) = detail
        .jobs
        .iter()
        .find(|job| job.state == CicdRunState::Failed)
    else {
        return Ok(json!({ "run": run_brief(run) }));
    };
    let excerpt =
        service::log_excerpt(ctx, repo_root, &run.id, &job.id, c::CONTEXT_LOG_MAX_BYTES).await?;
    Ok(json!({ "run": run_brief(run), "log": excerpt }))
}

async fn collect(ctx: &Ctx, repo_root: &Path) -> ForgeResult<Value> {
    let mut out = status(ctx, repo_root).await?;
    match service::recent_runs(ctx, repo_root, None).await {
        Ok(runs) => {
            let recent: Vec<Value> = runs
                .iter()
                .take(c::CONTEXT_RECENT_RUNS)
                .map(run_brief)
                .collect();
            out["recentRuns"] = json!(recent);
            if let Some(run) = latest_failed(&runs) {
                out["latestFailure"] = match failure_excerpt(ctx, repo_root, run).await {
                    Ok(value) => value,
                    Err(error) => json!({ "run": run_brief(run), "error": error_json(&error) }),
                };
            }
        }
        Err(error) => out["recentRunsError"] = error_json(&error),
    }
    Ok(out)
}

/// 这条对话的 CI/CD 上下文；不是 CI/CD 对话（或绑定读不出）时返回 `None`。
pub async fn for_thread(ctx: &Ctx, thread_id: &str) -> Option<Value> {
    let binding = match ctx.store.conversation(thread_id) {
        Ok(found) => found?,
        Err(error) => {
            tracing::warn!(target: c::LOG_TARGET, code = %error.code, "cicd turn context skipped");
            return None;
        }
    };
    let now = Instant::now();
    if let Some(value) = with_cache(|cache| cached_in(cache, &binding.repo_root, now)) {
        return Some(value);
    }
    let repo_root = Path::new(&binding.repo_root);
    let facts = match tokio::time::timeout(c::CONTEXT_TIMEOUT, collect(ctx, repo_root)).await {
        Ok(Ok(facts)) => facts,
        Ok(Err(error)) => json!({ "error": error_json(&error) }),
        Err(_) => {
            json!({ "error": { "code": codes::CONTEXT_TIMEOUT, "message": "CI/CD 信息获取超时" } })
        }
    };
    // 整体失败（超时、读不出项目）不缓存，下一轮重取。
    let failed = facts.get("error").is_some();
    let value = json!({ "repoRoot": binding.repo_root, "facts": facts });
    if !failed {
        with_cache(|cache| remember_in(cache, &binding.repo_root, now, &value));
    }
    Some(value)
}

#[cfg(test)]
#[path = "turn_context_tests.rs"]
mod tests;
