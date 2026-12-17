//! Agent 插件打包入口。Host 持有私钥与文件事务，Sidecar 只表达打包意图。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::plugin::creator_identity::signing_key;
use crate::plugin::pack::{PackError, PluginPackService};
use crate::security::server::{auth, SecurityState};

type RouteResult<T> = Result<Json<T>, (StatusCode, Json<GatewayError>)>;

#[derive(Debug, Deserialize)]
pub(crate) struct PluginPackRequest {
    source_dir: String,
    output_path: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct PluginPackResult {
    package_path: String,
    plugin_id: String,
    version: String,
    package_sha256: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct GatewayError {
    code: &'static str,
    message: String,
    retryable: bool,
}

pub(crate) async fn pack(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PluginPackRequest>,
) -> RouteResult<PluginPackResult> {
    authorize(&state, &headers)?;
    let (source, output) = crate::security::plugin_pack_scope::authorize_once(
        std::path::Path::new(&request.source_dir),
        std::path::Path::new(&request.output_path),
        &state.user_root(),
        &state.resource_dir,
    )
    .map_err(path_error)?;
    let seed = state
        .keyring
        .get_or_create_plugin_creator_seed()
        .map_err(|error| internal_error(error.to_string()))?;
    let key = signing_key(seed);
    let artifact = PluginPackService
        .pack(&source, &output, &key)
        .map_err(pack_error)?;
    Ok(Json(PluginPackResult {
        package_path: output.to_string_lossy().into_owned(),
        plugin_id: artifact.manifest.plugin_id,
        version: artifact.manifest.version,
        package_sha256: artifact.sha256,
    }))
}

fn authorize(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, Json<GatewayError>)> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(GatewayError {
                code: crate::plugin::codes::PLUGIN_PERMISSION_DENIED,
                message: "Security Gateway authentication failed".into(),
                retryable: false,
            }),
        ))
    }
}

fn path_error(error: crate::security::error::SecurityError) -> (StatusCode, Json<GatewayError>) {
    (
        StatusCode::FORBIDDEN,
        Json(GatewayError {
            code: crate::plugin::codes::PLUGIN_PATH_OUT_OF_SCOPE,
            message: error.to_string(),
            retryable: false,
        }),
    )
}

fn internal_error(message: String) -> (StatusCode, Json<GatewayError>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(GatewayError {
            code: crate::plugin::codes::PLUGIN_PACK_FAILED,
            message,
            retryable: false,
        }),
    )
}

fn pack_error(error: PackError) -> (StatusCode, Json<GatewayError>) {
    // 调用方可修正的输入问题（源码缺失 / 清单非法 / 体积超限）给 400 +
    // 细分错误码；宿主内部故障（IO / ZIP / 回读）才是 500。message 保留
    // PackError 的完整描述，Agent 据此自愈（如补建源码目录、修 manifest）。
    let status = if error.is_caller_error() {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    };
    (
        status,
        Json(GatewayError {
            code: error.protocol_code(),
            message: error.to_string(),
            retryable: false,
        }),
    )
}
