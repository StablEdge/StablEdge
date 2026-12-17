//! 本地模型核心（StablEdge Me，终端命令 `/models`）：状态、重试、配置代调、Key、来源信任。
//!
//! 业务全部复用图形版那一份（`me_core::ops`）：配置代调走同一份白名单，Key 只写系统凭据库；写操作先过账号写保护
//! （`manage::write_guard`，同图形版的 `account_write_guard`）。核心状态变化推 `me_core_status` 给所有终端。
//! 线上常量在 [`names`]（`protocol_me.rs`）。团队版不认这些方法、不列能力串（`routes.rs` 里问的第二站）。

use serde_json::Value;

use super::protocol::BridgeResult;

#[path = "protocol_me.rs"]
pub(super) mod names;

/// 这个方法归不归这里分派（团队版一个不认）。
pub(super) fn handles(method: &str) -> bool {
    cfg!(feature = "me") && names::methods::ALL.contains(&method)
}

/// 本模块报给 `hello.host.capabilities` 的能力串（只有 StablEdge Me 列）。
pub(super) fn capabilities() -> &'static [&'static str] {
    if cfg!(feature = "me") {
        &names::CAPABILITIES
    } else {
        &[]
    }
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    imp::dispatch(method, params).await
}

/// 起桥时登记一次（同其他族的 `spawn_forwarder`）：核心状态变化推给所有已认证连接。
pub(super) fn spawn_forwarder() {
    imp::spawn_forwarder();
}

#[cfg(feature = "me")]
mod imp {
    use serde_json::{json, Value};
    use zeroize::Zeroizing;

    use super::super::broadcast;
    use super::super::manage::{bad_param, host_error, to_json, write_guard};
    use super::super::protocol::{required_str, BridgeError, BridgeResult};
    use super::names::{events, methods, params as p};
    use crate::me_core::{ops, MeCoreConfigRequest};
    use crate::state::AppState;

    pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
        let state = crate::host::app_state();
        match method {
            methods::ME_STATUS => Ok(to_json(&ops::current_status())),
            methods::ME_RESTART => {
                let _scope_guard = write_guard(state, methods::ME_RESTART).await?;
                let status = ops::restart().await.map_err(host_error)?;
                Ok(to_json(&status))
            }
            methods::ME_CONFIG_REQUEST => config_request(state, params).await,
            methods::ME_KEY_SET => key_set(state, params).await,
            methods::ME_KEY_DELETE => {
                let provider = required_str(params, p::PROVIDER)?;
                let slot = required_str(params, p::SLOT)?;
                let _scope_guard = write_guard(state, methods::ME_KEY_DELETE).await?;
                ops::key_delete(state, provider, slot).map_err(host_error)?;
                Ok(json!({}))
            }
            methods::ME_ORIGINS_LIST => {
                let _scope_guard = write_guard(state, methods::ME_ORIGINS_LIST).await?;
                let keys: Vec<Value> = ops::origins_list(state)
                    .map_err(host_error)?
                    .into_iter()
                    .map(|key| json!({ p::KEY_REF: key.key_ref, p::ORIGINS: key.origins }))
                    .collect();
                Ok(json!({ p::KEYS: keys }))
            }
            methods::ME_ORIGINS_TRUST => origins_change(state, params, true).await,
            _ => origins_change(state, params, false).await,
        }
    }

    /// Key 明文只借用请求里的那一份、复制进 `Zeroizing`；请求本身由连接在分派后清零（敏感方法表）。
    async fn key_set(state: &AppState, params: &Value) -> BridgeResult {
        let provider = required_str(params, p::PROVIDER)?;
        let slot = required_str(params, p::SLOT)?;
        let secret = Zeroizing::new(required_str(params, p::SECRET)?.to_owned());
        let _scope_guard = write_guard(state, methods::ME_KEY_SET).await?;
        let applied = ops::key_set(state, provider, slot, secret)
            .await
            .map_err(host_error)?;
        Ok(json!({ p::APPLIED: applied }))
    }

    async fn config_request(state: &AppState, params: &Value) -> BridgeResult {
        let request = config_request_of(params)?;
        let _scope_guard = write_guard(state, methods::ME_CONFIG_REQUEST).await?;
        let response = ops::config_request(state, &request)
            .await
            .map_err(host_error)?;
        Ok(to_json(&response))
    }

    /// `{method, path, query?, body?}` → 代调请求；`query` 只收字符串到字符串的对象。
    pub(super) fn config_request_of(params: &Value) -> Result<MeCoreConfigRequest, BridgeError> {
        let query = match params.get(p::QUERY) {
            None | Some(Value::Null) => None,
            Some(value) => {
                Some(serde_json::from_value(value.clone()).map_err(|_| bad_param(p::QUERY))?)
            }
        };
        Ok(MeCoreConfigRequest {
            method: required_str(params, p::METHOD)?.to_owned(),
            path: required_str(params, p::PATH)?.to_owned(),
            query,
            body: params.get(p::BODY).filter(|body| !body.is_null()).cloned(),
        })
    }

    /// `{key_ref, origins: [..]}`：信任或撤销，回 `{origins}`。
    async fn origins_change(state: &AppState, params: &Value, trust: bool) -> BridgeResult {
        let key_ref = required_str(params, p::KEY_REF)?;
        let origins = origins_of(params)?;
        let operation = if trust {
            methods::ME_ORIGINS_TRUST
        } else {
            methods::ME_ORIGINS_UNTRUST
        };
        let _scope_guard = write_guard(state, operation).await?;
        let result = if trust {
            ops::origins_trust(state, key_ref, &origins)
        } else {
            ops::origins_untrust(state, key_ref, &origins)
        };
        Ok(json!({ p::ORIGINS: result.map_err(host_error)? }))
    }

    pub(super) fn origins_of(params: &Value) -> Result<Vec<String>, BridgeError> {
        params
            .get(p::ORIGINS)
            .and_then(Value::as_array)
            .and_then(|list| {
                list.iter()
                    .map(|item| item.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
            })
            .ok_or_else(|| bad_param(p::ORIGINS))
    }

    pub(super) fn spawn_forwarder() {
        ops::on_status_change(|status| {
            broadcast::publish(events::ME_CORE_STATUS, to_json(status));
        });
    }
}

#[cfg(not(feature = "me"))]
mod imp {
    use serde_json::Value;

    use super::super::manage::unsupported;
    use super::super::protocol::BridgeResult;

    /// 团队版走不到（`handles` 恒为 false），保险起见回未知方法。
    pub(super) async fn dispatch(method: &str, _params: &Value) -> BridgeResult {
        Err(unsupported(method))
    }

    pub(super) fn spawn_forwarder() {}
}

#[cfg(all(test, feature = "me"))]
#[path = "me_core_tests.rs"]
mod tests;
