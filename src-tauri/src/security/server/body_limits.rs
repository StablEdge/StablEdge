//! 个别路由的请求体上限（`build_router` 里按路由 `.layer(...)` 挂上）。

use super::routes;
use axum::extract::DefaultBodyLimit;

pub(super) fn file_write_body_limit() -> DefaultBodyLimit {
    DefaultBodyLimit::max(routes::file::FILE_WRITE_BODY_MAX_BYTES)
}

pub(super) fn subagent_idle_body_limit() -> DefaultBodyLimit {
    DefaultBodyLimit::max(routes::subagent_idle::IDLE_BODY_LIMIT_BYTES)
}
