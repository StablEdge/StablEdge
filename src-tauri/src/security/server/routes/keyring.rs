//! `/secure/keyring/*` 路由族——封装 OS 原生密钥库的查询。
//!
//! - `POST /secure/keyring/get` → [`keyring_get`]
//! - `POST /secure/keyring/list` → [`keyring_list`]
//!
//! 所有调用经 [`crate::security::ApiKeyStore`] 落到 OS 原生密钥库；密钥
//! 明文在 loopback HTTP 上传输（依赖 `127.0.0.1` 隔离），与拆分前完全
//! 一致。

use super::super::SecurityState;
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, CredentialState,
    LEGACY_KEY_GC_MIN_VERSION,
};
use crate::security::error::SecurityError;
use crate::security::redaction::redact_display;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct KeyringGetRequest {
    provider: String,
}

#[derive(Serialize)]
pub(crate) struct KeyringGetResponse {
    key: String,
}

#[derive(Serialize)]
pub(crate) struct KeyringListResponse {
    providers: Vec<String>,
}

/// `POST /secure/keyring/get` — 从 OS 密钥库读取指定 provider 的 API key。
///
/// - **调用方**：sidecar (`security_proxy.get_api_key`)
/// - **安全守卫**：`ApiKeyStore`（OS 原生密钥库访问）
/// - **请求体**：`{ provider: String }`
/// - **响应**：`{ key: String }`
/// - **风险**：密钥明文在 loopback HTTP 传输，依赖 127.0.0.1 隔离
pub(crate) async fn keyring_get(
    State(state): State<SecurityState>,
    Json(req): Json<KeyringGetRequest>,
) -> Result<Json<KeyringGetResponse>, SecurityError> {
    tracing::debug!("keyring_get: provider={}", redact_display(&req.provider));
    // 硬边界第 3 条：有本地模型核心的形态里 Key 只交给核心（经 stdin 与配置令牌），sidecar 读不到明文。
    if crate::flavor::caps::LOCAL_MODEL_CORE {
        return Err(SecurityError::KeyNotFound(req.provider));
    }
    let scope = state.account_scope.snapshot();
    let registry = CredentialRegistry::for_scope(&scope)?;
    let locator = CredentialLocator::for_scope(
        &scope,
        CredentialKind::ModelApiKey,
        &req.provider,
        "primary",
    )?;
    let legacy = if scope.auth_tenant_id == "local" {
        vec![req.provider.clone()]
    } else {
        Vec::new()
    };
    let key = registry
        .load_with_legacy(&state.keyring, &locator, &legacy, LEGACY_KEY_GC_MIN_VERSION)?
        .ok_or_else(|| SecurityError::KeyNotFound(req.provider.clone()))?;
    Ok(Json(KeyringGetResponse { key }))
}

/// `POST /secure/keyring/list` — 列出密钥库中已存储的 provider 名称。
///
/// - **调用方**：sidecar (`security_proxy.list_api_keys`)
/// - **安全守卫**：`ApiKeyStore`
/// - **请求体**：无
/// - **响应**：`{ providers: String[] }`
pub(crate) async fn keyring_list(
    State(state): State<SecurityState>,
) -> Result<Json<KeyringListResponse>, SecurityError> {
    let scope = state.account_scope.snapshot();
    let registry = CredentialRegistry::for_scope(&scope)?;
    if scope.auth_tenant_id == "local" {
        for provider in state.keyring.list_providers()? {
            let locator = CredentialLocator::for_scope(
                &scope,
                CredentialKind::ModelApiKey,
                &provider,
                "primary",
            )?;
            registry.load_with_legacy(
                &state.keyring,
                &locator,
                std::slice::from_ref(&provider),
                LEGACY_KEY_GC_MIN_VERSION,
            )?;
        }
    }
    let mut providers = registry
        .list_current_scope()?
        .into_iter()
        .filter(|row| {
            row.locator.kind == CredentialKind::ModelApiKey
                && row.state != CredentialState::NeedsReauth
        })
        .map(|row| row.locator.resource_id)
        .collect::<Vec<_>>();
    providers.sort();
    providers.dedup();
    Ok(Json(KeyringListResponse { providers }))
}
