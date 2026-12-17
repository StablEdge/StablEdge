//! 数据维护期的网关拦截中间件：维护进行中时除 `/health` 外一律 503，否则在写锁读侧放行。

use axum::{
    extract::State,
    http::{Request, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub(super) async fn reject_during_maintenance(
    State((active, write_lock)): State<(Arc<AtomicBool>, Arc<tokio::sync::RwLock<()>>)>,
    request: Request<axum::body::Body>,
    next: Next,
) -> Response {
    if request.uri().path() == "/health" {
        return next.run(request).await;
    }
    if maintenance_blocks_path(active.load(Ordering::Acquire), request.uri().path()) {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "code": "MAINTENANCE_ACTIVE",
                "message": "data maintenance is active",
                "retryable": true
            })),
        )
            .into_response();
    }
    let _write_guard = write_lock.read().await;
    if maintenance_blocks_path(active.load(Ordering::Acquire), request.uri().path()) {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "code": "MAINTENANCE_ACTIVE",
                "message": "data maintenance is active",
                "retryable": true
            })),
        )
            .into_response();
    }
    next.run(request).await
}

pub(super) fn maintenance_blocks_path(active: bool, path: &str) -> bool {
    active && path != "/health"
}
