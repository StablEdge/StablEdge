//! 白名单短读路由的逐条超时。
//!
//! 为什么只按路由逐条加：网关里有大量本来就要跑很久的路由（shell、浏览器、检索、终端、子代理、
//! 沙箱、插件……），全局超时会误杀它们。这里只给「纯读 / 元数据」路由加，且每条都比 sidecar 侧
//! 对应调用的超时短，让 sidecar 拿到明确的 504，而不是自己超时后留下一个仍在跑的宿主请求。
//!
//! 不加超时的写路由：`/secure/cache-boundary/commit` 在写串行锁内 `spawn_blocking` 写库，
//! 超时只会丢掉 handler（锁随之释放），阻塞线程里的写库仍会继续，打破写串行、且 504 时
//! 写入可能已成功，所以刻意不加。
//!
//! 超时返回 504 + 统一错误体（[`SecurityError::SandboxTimeout`]），只记路由路径与耗时，不记 body。

use std::time::{Duration, Instant};

use axum::extract::Request;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, MethodRouter};

use super::routes;
use super::SecurityState;
use crate::security::error::SecurityError;

/// `/secure/cache-boundary/read`：sidecar `read_cache_boundary` 5s。
pub(super) const CACHE_BOUNDARY_READ_TIMEOUT: Duration = Duration::from_secs(4);
/// `/secure/context-cycle/read`：sidecar `read_context_cycle` 15s。
pub(super) const CONTEXT_CYCLE_READ_TIMEOUT: Duration = Duration::from_secs(12);
/// `/secure/project-instructions/read`：sidecar `read_project_instructions` 15s（含 SSH 远端索引）。
pub(super) const PROJECT_INSTRUCTIONS_READ_TIMEOUT: Duration = Duration::from_secs(12);
/// `/secure/path/classify`：sidecar `classify_path` 10s。
pub(super) const PATH_CLASSIFY_TIMEOUT: Duration = Duration::from_secs(8);
/// `GET /secure/config/scope`：sidecar `get_access_scope` 5s。
pub(super) const CONFIG_SCOPE_TIMEOUT: Duration = Duration::from_secs(4);

/// 给单条路由加超时；只包这一条，不影响其它路由。
pub(super) fn timed<S>(router: MethodRouter<S>, limit: Duration) -> MethodRouter<S>
where
    S: Clone + Send + Sync + 'static,
{
    router.route_layer(middleware::from_fn(move |req: Request, next: Next| {
        enforce(limit, req, next)
    }))
}

async fn enforce(limit: Duration, req: Request, next: Next) -> Response {
    // `path()` 不含查询串：`config/scope` 的 thread_id 不进日志。
    let route = req.uri().path().to_owned();
    let started = Instant::now();
    match tokio::time::timeout(limit, next.run(req)).await {
        Ok(response) => response,
        Err(_) => {
            tracing::warn!(
                route = %route,
                elapsed_ms = started.elapsed().as_millis(),
                limit_ms = limit.as_millis(),
                "security gateway short-read route timed out"
            );
            SecurityError::SandboxTimeout(limit.as_secs()).into_response()
        }
    }
}

pub(super) fn cache_boundary_read() -> MethodRouter<SecurityState> {
    timed(
        post(routes::cache_boundary::read_cache_boundary),
        CACHE_BOUNDARY_READ_TIMEOUT,
    )
}

pub(super) fn context_cycle_read() -> MethodRouter<SecurityState> {
    timed(
        post(routes::context_cycle::read_context_cycle),
        CONTEXT_CYCLE_READ_TIMEOUT,
    )
}

pub(super) fn project_instructions_read() -> MethodRouter<SecurityState> {
    timed(
        post(routes::project_instructions::read_project_instructions),
        PROJECT_INSTRUCTIONS_READ_TIMEOUT,
    )
}

pub(super) fn path_classify() -> MethodRouter<SecurityState> {
    timed(
        post(routes::path_policy::path_classify),
        PATH_CLASSIFY_TIMEOUT,
    )
}

pub(super) fn config_scope() -> MethodRouter<SecurityState> {
    timed(get(routes::scope::get_access_scope), CONFIG_SCOPE_TIMEOUT)
}

#[cfg(test)]
#[path = "route_timeout_tests.rs"]
mod tests;
