//! `question.secret_submit`（plan-c-t1b §3.2）：终端掩码表单交上来的值由宿主直接写进本机保管处，
//! 只把标记交给 sidecar（写入函数与图形版、手机卡片同一批）。流程：校验 → `InFlight` → 抢手机端的锁 →
//! 查作用域 → 写入 → 记标记 → 整张卡都了结就替整张卡作答。失败放回 `Open`，只回下游错误码，
//! `message` 由桥重新生成。值取出后放进 `Zeroizing`，不进日志、不进错误文本。

use std::sync::Arc;

use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::connection::Connection;
use super::protocol::account::{codes, keys};
use super::protocol::{required_str, BridgeError, BridgeResult};
use super::secret_card_kind::{actions, Kind};
use super::secret_cards::{accepted, answered, need_id};
use super::secret_cards_registry::Entry;
use super::text::localized;
use super::LOG_TARGET;
use crate::commands::agent::hitl::agent_submit_question_answer_inner;
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::{SCOPE_STALE, SCOPE_WRITE_FROZEN};
use crate::commands::{browser_credential, secret_env, secret_env_remote};
use crate::mobile::secret_input::MobileSecretClaim;
use crate::security::secret_env::MAX_VALUE_BYTES;
use crate::settings_core::SettingsInitiator;
use crate::state::AppState;

mod group;
use group::check_group;

/// 表单交上来的值（只在 `save` 时有）。
pub(super) enum Input {
    None,
    Credential {
        username: String,
        password: Zeroizing<String>,
    },
    SecretEnv {
        values: Vec<(String, Zeroizing<String>)>,
        group: Option<String>,
    },
}

pub(super) fn fields_invalid(field: &str) -> BridgeError {
    localized(
        codes::SECRET_FIELDS_INVALID,
        keys::SECRET_FIELDS_INVALID,
        &[("field", field)],
    )
    .with_field("field", field)
}

fn not_found() -> BridgeError {
    localized(
        codes::SECRET_QUESTION_NOT_FOUND,
        keys::SECRET_NOT_FOUND,
        &[],
    )
}

fn scope_changed() -> BridgeError {
    localized(codes::SECRET_SCOPE_CHANGED, keys::SECRET_SCOPE_CHANGED, &[])
}

/// 下游写入失败：作用域类的错统一成 `SECRET_SCOPE_CHANGED`，其余原样回 code、文案重新生成。
pub(super) fn store_failed(error: &SerializableError) -> BridgeError {
    if matches!(error.code.as_str(), SCOPE_STALE | SCOPE_WRITE_FROZEN) {
        return scope_changed();
    }
    localized(
        &error.code,
        keys::SECRET_STORE_FAILED,
        &[("code", &error.code)],
    )
}

/// 组名：请求里给了（字符串，空串表示不入组）就用它，没给用登记时 agent 建议的。
fn wanted_group(entry: &Entry, params: &Value) -> Option<String> {
    match params.get("group").and_then(Value::as_str) {
        Some(raw) => Some(raw.trim().to_owned()).filter(|g| !g.is_empty()),
        None => entry.group.clone(),
    }
}

/// 按卡片种类和动作校验并取出值（纯函数）。
pub(super) fn read_input(
    entry: &Entry,
    action: &str,
    params: &Value,
) -> Result<Input, BridgeError> {
    if action == actions::DECLINE {
        return Ok(Input::None);
    }
    if action != entry.kind.action() {
        return Err(fields_invalid("action"));
    }
    match entry.kind {
        Kind::Credential => {
            let username = params
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| fields_invalid("username"))?;
            let password = params
                .get("password")
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| fields_invalid("password"))?;
            Ok(Input::Credential {
                username: username.to_owned(),
                password: Zeroizing::new(password.to_owned()),
            })
        }
        Kind::SecretEnv => {
            let object = params
                .get("values")
                .and_then(Value::as_object)
                .ok_or_else(|| fields_invalid("values"))?;
            if let Some(extra) = object.keys().find(|name| !entry.names.contains(name)) {
                return Err(fields_invalid(extra));
            }
            let mut values = Vec::with_capacity(entry.names.len());
            for name in &entry.names {
                let value = object
                    .get(name)
                    .and_then(Value::as_str)
                    .filter(|v| !v.is_empty() && v.len() <= MAX_VALUE_BYTES)
                    .ok_or_else(|| fields_invalid(name))?;
                values.push((name.clone(), Zeroizing::new(value.to_owned())));
            }
            let group = wanted_group(entry, params);
            Ok(Input::SecretEnv { values, group })
        }
        _ => Ok(Input::None),
    }
}

/// 桥上的 `question.secret_submit`。
pub(super) async fn submit(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    let question_id = required_str(params, "question_id")?;
    let sub_id = required_str(params, "sub_id")?;
    let action = required_str(params, "action")?;
    let entry = conn
        .account
        .secrets()
        .entry(question_id, sub_id)
        .ok_or_else(not_found)?;
    let state = crate::host::app_state();
    if action == actions::CHECK_GROUP {
        return check_group(state, &entry, params);
    }
    let input = read_input(&entry, action, params)?;
    if !conn.account.secrets().begin(question_id, sub_id) {
        return Err(not_found());
    }
    let need = need_id(question_id);
    if crate::mobile::secret_input::claim(&need) == MobileSecretClaim::Phone {
        conn.account.secrets().remove(question_id);
        return Err(not_found());
    }
    conn.account.secrets().mark_claimed(question_id);
    let outcome = match input {
        Input::None if action == actions::DECLINE => {
            Ok((entry.kind.decline_marker(), String::new()))
        }
        input => execute(state, &entry, input).await,
    };
    let (marker, free_text) = match outcome {
        Ok(done) => done,
        Err(error) => {
            conn.account.secrets().reopen(question_id, sub_id);
            let _ = crate::mobile::secret_input::settle(&need, None);
            return Err(error);
        }
    };
    tracing::info!(target: LOG_TARGET, marker, "tui secret question resolved");
    conn.account
        .secrets()
        .resolve(question_id, sub_id, marker, free_text);
    let ready = conn.account.secrets().ready_answers(question_id);
    let Some(answers) = ready else {
        return Ok(json!({ "marker": marker, "submitted": false, "accepted": false }));
    };
    let body = json!({ "answers": answers }).to_string();
    let accepted = match agent_submit_question_answer_inner(state, question_id.to_owned(), body)
        .await
    {
        Ok(reply) => accepted(&reply),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "tui secret answer submit failed");
            false
        }
    };
    answered(conn, question_id, accepted);
    Ok(json!({ "marker": marker, "submitted": true, "accepted": accepted }))
}

/// 作用域查过以后按种类写入；返回（标记，free_text）。credential 的 free_text 是用户名（同图形版）。
async fn execute(
    state: &AppState,
    entry: &Entry,
    input: Input,
) -> Result<(&'static str, String), BridgeError> {
    let scope = entry
        .scope
        .as_ref()
        .filter(|scope| state.account_scope_token_is_current(scope))
        .ok_or_else(scope_changed)?;
    let thread_id = Some(entry.thread_id.as_str()).filter(|id| !id.is_empty());
    let mut free_text = String::new();
    let result = match (entry.kind, input) {
        (Kind::Credential, Input::Credential { username, password }) => {
            free_text = username.clone();
            browser_credential::upsert_for_agent(
                state,
                &entry.domain,
                &username,
                &password,
                scope,
                SettingsInitiator::Terminal,
            )
            .await
        }
        (Kind::SecretEnv, Input::SecretEnv { values, group }) => {
            let target = secret_env::SetTarget {
                description: &entry.description,
                group: group.as_deref(),
                thread_id,
            };
            // `NamedValue` 是普通 String，进了写入函数就清不了零（已知限制，同手机卡片）。
            let items = values
                .iter()
                .map(|(n, v)| (n.clone(), v.to_string()))
                .collect();
            secret_env::store_values(state, items, target, scope).await
        }
        (Kind::SecretEnvDelete, _) => {
            secret_env::delete_values(state, &entry.names, thread_id, scope)
                .await
                .map(|_| ())
        }
        (Kind::TokenGrant, _) => {
            let thread_id = thread_id.ok_or_else(|| fields_invalid("thread_id"))?;
            secret_env::grant_token(state, thread_id, scope).await
        }
        (Kind::RemoteGrant, _) => {
            secret_env_remote::grant_host(state, &entry.profile_id, &entry.names, scope)
                .await
                .map(|_| ())
        }
        (Kind::PluginActivation, _) => {
            let thread_id = thread_id.ok_or_else(|| fields_invalid("thread_id"))?;
            crate::commands::plugins::plugin_thread_activate_inner(
                state,
                thread_id,
                &entry.plugin_id,
                scope,
            )
            .await
            .map(|_| ())
        }
        _ => return Err(fields_invalid("action")),
    };
    result.map_err(|error| {
        tracing::warn!(target: LOG_TARGET, code = %error.code, "tui secret store failed");
        store_failed(&error)
    })?;
    Ok((entry.kind.success_marker(), free_text))
}

#[cfg(test)]
#[path = "secret_cards_exec_tests.rs"]
mod tests;
