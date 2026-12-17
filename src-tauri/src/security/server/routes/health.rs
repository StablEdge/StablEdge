//! `POST /health` — Security Gateway 健康探针。

use super::super::types::OpResult;
use axum::Json;

/// `POST /health` — 网关健康探针。
///
/// - **调用方**：sidecar (`security_proxy.health_check`)
/// - **安全守卫**：无
/// - **响应**：`{ success: true }`
pub(crate) async fn health_check() -> Json<OpResult> {
    Json(OpResult::ok())
}
