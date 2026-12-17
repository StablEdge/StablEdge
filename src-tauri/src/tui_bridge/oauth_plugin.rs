//! `plugin.oauth.*`：插件 OAuth（只做包装，业务在 `plugin::oauth::service`）。

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::connection::Connection;
use super::super::oauth_flows::{self as flows, Domain};
use super::super::protocol::{codes, events, required_str, BridgeResult};
use super::super::text::{self, localized};
use super::super::LOG_TARGET;
use super::{
    browser_mode, host_error, log_manual, manual_params, ok, scope_token, target_of,
    PARAM_CREDENTIAL_ID, PARAM_FLOW_ID, PARAM_PLUGIN_ID,
};
use crate::plugin::oauth::service::{self, TerminalBegun};
use crate::security::redaction::redact_secret;
use crate::state::AppState;

const PARAM_SECRET: &str = "secret";
/// `plugin.oauth.begin` 应答里的回调方式（插件声明的 `callback_mode`）：浮层按它选提示文案。
const CALLBACK_KIND_FIELD: &str = "callback_kind";

pub(super) async fn status(state: &AppState, params: &Value) -> BridgeResult {
    let plugin_id = required_str(params, PARAM_PLUGIN_ID)?;
    let rows = service::status(state, plugin_id)
        .await
        .map_err(host_error)?;
    Ok(json!(rows))
}

/// 发起：先推 `plugin.oauth.pending`（只给本连接），了结推 `plugin.oauth.completed`。
pub(super) async fn begin(
    conn: &Arc<Connection>,
    state: &AppState,
    params: &Value,
) -> BridgeResult {
    let plugin_id = required_str(params, PARAM_PLUGIN_ID)?;
    let credential_id = required_str(params, PARAM_CREDENTIAL_ID)?;
    let mode = browser_mode(params)?;
    let TerminalBegun {
        flow,
        callback_kind,
    } = service::begin(state, plugin_id, credential_id, mode)
        .await
        .map_err(host_error)?;
    let flow_id = flow.flow_id.clone();
    let (mut view, done) = flows::flow_view(Domain::Plugin, flow, false);
    view[CALLBACK_KIND_FIELD] = Value::from(callback_kind);
    let target = target_of(&[
        (PARAM_PLUGIN_ID, plugin_id),
        (PARAM_CREDENTIAL_ID, credential_id),
    ]);
    let mut pending = target.clone();
    pending.insert(PARAM_FLOW_ID.into(), Value::from(flow_id.as_str()));
    pending.insert("expires_at".into(), view["expires_at"].clone());
    conn.push_event(events::PLUGIN_OAUTH_PENDING, Value::Object(pending));
    flows::track(conn, Domain::Plugin, &flow_id, target, done);
    Ok(view)
}

pub(super) async fn complete_manual(
    conn: &Arc<Connection>,
    state: &AppState,
    params: &Value,
) -> BridgeResult {
    let (flow_id, callback_url) = manual_params(conn, Domain::Plugin, params)?;
    let result = service::complete_manual(state, flow_id, callback_url).await;
    log_manual(Domain::Plugin, flow_id, callback_url, result)
}

/// 记一笔存 secret（只记有没有，不记值）。
pub(super) fn log_secret_set(plugin_id: &str, credential_id: &str, secret: &str, stored: bool) {
    tracing::info!(
        target: LOG_TARGET,
        plugin_id,
        credential_id,
        secret = redact_secret(secret),
        stored,
        "tui plugin oauth client secret set"
    );
}

pub(super) async fn client_secret_set(state: &AppState, params: &Value) -> BridgeResult {
    let plugin_id = required_str(params, PARAM_PLUGIN_ID)?;
    let credential_id = required_str(params, PARAM_CREDENTIAL_ID)?;
    // secret 原样收（不去空白），空串按缺参数。
    let secret = params
        .get(PARAM_SECRET)
        .and_then(Value::as_str)
        .filter(|secret| !secret.is_empty())
        .ok_or_else(|| {
            localized(
                codes::BAD_REQUEST,
                text::keys::MISSING_PARAM,
                &[("name", PARAM_SECRET)],
            )
        })?;
    let token = scope_token(state)?;
    let result = service::client_secret_set(state, &token, plugin_id, credential_id, secret).await;
    log_secret_set(plugin_id, credential_id, secret, result.is_ok());
    result.map_err(host_error)?;
    ok()
}

pub(super) async fn disconnect(state: &AppState, params: &Value) -> BridgeResult {
    let plugin_id = required_str(params, PARAM_PLUGIN_ID)?;
    let credential_id = required_str(params, PARAM_CREDENTIAL_ID)?;
    let token = scope_token(state)?;
    let revoked = service::disconnect(state, &token, plugin_id, credential_id)
        .await
        .map_err(host_error)?;
    Ok(json!({ "ok": true, "revoked": revoked }))
}
