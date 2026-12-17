//! 只读设置与诊断：`diag.last_exit`、`diag.log_bundle`、`settings.safety`（常量在
//! `protocol_settings.rs`）。终端里改不了的设置只给看；改动仍去图形版。能改的两项（支10b）转给
//! [`super::settings_shell`]（默认终端 shell）与 [`super::settings_autostart`]（开机自启）。
//!
//! - 上次退出只给原因、时间、版本与异常次数，不带调用栈、panic 位置、线程名与附加说明；
//! - 日志包与图形版「打包日志」同一份核心（`diag::export_core`），白名单 + 脱敏，不联网；
//! - 安全设置读 sidecar 通用设置（只读 GET，不进缓存）、用户配置与对话覆盖，不改任何状态；
//! - `diag.last_exit` 与 `settings.safety` 都带凭据库状态（只读）：`credential_store` 与登录态里同形，
//!   `system_store` 是系统凭据库现在能不能用（见 [`super::credential_store::system_store`]）。

use std::path::PathBuf;

use serde_json::{json, Value};

use super::protocol::settings::{codes, fields, methods};
use super::protocol::{optional_str, BridgeResult};
use super::text::localized;
use super::LOG_TARGET;
use crate::channel::config::RemotePermission;
use crate::crash::LastExitStatus;
use crate::diag::codes::DIAG_BUNDLE_WRITE_FAILED;
use crate::diag::export_core::{self, BundleIdentity, DirProblem};
use crate::settings_core::safety::fields::CLI_UNATTENDED_PROFILE;
use crate::thread_access_scope::effective::{self, Lookup};
use crate::thread_access_scope::ScopeValue;

/// 归这里分派的方法名前缀。
const METHOD_PREFIXES: [&str; 2] = ["diag.", "settings."];

/// sidecar 通用设置里展示的三个字段（与 `src/features/settings/tabs/agent/generalSettings.ts` 同名）。
const SIDECAR_CONFIRMATION: &str = "agent_safety_confirmation_enabled";
const SIDECAR_APPROVAL_TIMEOUT: &str = "approval_timeout_seconds";
const SIDECAR_UNTIMED_CATEGORIES: &str = "untimed_card_categories";

/// 访问范围生效值的来源。
const SOURCE_GLOBAL: &str = "global";
const SOURCE_THREAD: &str = "thread";
/// 对话覆盖读不出来：生效值按受限。
const SOURCE_UNAVAILABLE: &str = "unavailable";

/// 错误文案的语言键（`tui.json` 的 `bridge.*`）。
pub(super) mod keys {
    pub const DIR_INVALID: &str = "tui:bridge.diagDirInvalid";
    pub const BUNDLE_FAILED: &str = "tui:bridge.diagBundleFailed";
    pub const SETTINGS_UNAVAILABLE: &str = "tui:bridge.settingsUnavailable";
}

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    METHOD_PREFIXES
        .iter()
        .any(|prefix| method.starts_with(prefix))
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::DIAG_LAST_EXIT => Ok(with_credential_state(last_exit_json(
            &crate::crash::last_exit_status(),
        ))),
        methods::DIAG_LOG_BUNDLE => log_bundle(params).await,
        methods::SETTINGS_SAFETY => safety(params).await.map(with_credential_state),
        methods::DEFAULT_SHELL_GET => super::settings_shell::get(),
        methods::DEFAULT_SHELL_SET => super::settings_shell::set(params),
        methods::AUTOSTART_GET => super::settings_autostart::get().await,
        methods::AUTOSTART_SET => super::settings_autostart::set(params).await,
        other => Err(localized(
            super::protocol::codes::UNKNOWN_METHOD,
            super::text::keys::UNKNOWN_METHOD,
            &[("method", other)],
        )),
    }
}

/// 补上凭据库状态：存放处启动时定下、之后不变，这里只读，不另做探测；不带「没存下」的原因（那个在登录态里）。
fn with_credential_state(value: Value) -> Value {
    credential_state(value, &crate::security::keyring::credential_backend())
}

pub(super) fn credential_state(
    mut value: Value,
    backend: &crate::security::keyring::CredentialBackend,
) -> Value {
    value["credential_store"] = super::credential_store::shape(backend);
    value["system_store"] = Value::from(super::credential_store::system_store(backend));
    value
}

/// 上次退出的精简形状：只留原因、时间、版本。
pub(super) fn last_exit_json(status: &LastExitStatus) -> Value {
    let previous = status.previous.as_ref().map(|record| {
        json!({
            "kind": record.kind,
            "reason": record.reason,
            "at": record.at,
            "version": record.version,
        })
    });
    let incidents: Vec<Value> = status
        .incidents
        .iter()
        .map(|record| json!({ "reason": record.reason, "at": record.at }))
        .collect();
    json!({
        "previous": previous,
        "abnormal": status.abnormal,
        "incidents": incidents,
    })
}

async fn log_bundle(params: &Value) -> BridgeResult {
    let requested = optional_str(params, fields::DIR).map(PathBuf::from);
    let dir = export_core::resolve_dir(requested.as_deref()).map_err(|problem| match problem {
        DirProblem::Invalid => localized(codes::DIAG_DIR_INVALID, keys::DIR_INVALID, &[]),
        DirProblem::CreateFailed(error) => {
            tracing::warn!(target: LOG_TARGET, %error, "create default log bundle dir failed");
            localized(DIAG_BUNDLE_WRITE_FAILED, keys::BUNDLE_FAILED, &[])
        }
    })?;
    let user_root = crate::host::try_app_state().map(|state| state.user_root());
    let identity = BundleIdentity::without_package(user_root);
    let written =
        crate::runtime::spawn_blocking(move || export_core::export_to_dir(&dir, &identity))
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| result.map_err(|error| error.message));
    match written {
        Ok(result) => serde_json::to_value(result)
            .map_err(|_| localized(DIAG_BUNDLE_WRITE_FAILED, keys::BUNDLE_FAILED, &[])),
        Err(error) => {
            // 系统错误可能含路径，只进日志（`export_core` 已记过一条）。
            tracing::debug!(target: LOG_TARGET, %error, "log bundle over the bridge failed");
            Err(localized(
                DIAG_BUNDLE_WRITE_FAILED,
                keys::BUNDLE_FAILED,
                &[],
            ))
        }
    }
}

/// 读到的安全相关值（纯数据，[`safety_json`] 拼应答）。
pub(super) struct SafetyInputs {
    /// sidecar 通用设置的 `data`；sidecar 没就绪时为 `None`。
    pub general: Option<Value>,
    pub global_scope: ScopeValue,
    /// 带了 `thread_id` 时这条对话的覆盖。
    pub thread: Option<Lookup>,
    pub terminal_logs_readable: bool,
    /// 命令行无人值守轮最多到哪一档（Q-318 S1）。
    pub cli_unattended_profile: RemotePermission,
}

async fn safety(params: &Value) -> BridgeResult {
    let Some(state) = crate::host::try_app_state() else {
        return Err(localized(
            codes::SETTINGS_UNAVAILABLE,
            keys::SETTINGS_UNAVAILABLE,
            &[],
        ));
    };
    let thread_id = optional_str(params, fields::THREAD_ID).map(str::to_owned);
    Ok(safety_json(&safety_inputs(state, thread_id).await?))
}

/// 读安全相关的三处存储（sidecar 通用设置读不到不算错，那几项为 `null`）；可写的
/// `settings.safety.get/set`（`settings_write/safety.rs`）也用它。
pub(super) async fn safety_inputs(
    state: &crate::state::AppState,
    thread_id: Option<String>,
) -> Result<SafetyInputs, super::protocol::BridgeError> {
    let general = match crate::thread_safety::global::read_general(state).await {
        Ok(data) => Some(data),
        Err(error) => {
            tracing::debug!(target: LOG_TARGET, %error, "general settings not readable");
            None
        }
    };
    let root = state.user_root();
    let read = crate::runtime::spawn_blocking(move || {
        let config = crate::security::user_config::UserConfig::load(&root);
        let thread = thread_id.map(|id| effective::lookup(&root, &id));
        (config, thread)
    })
    .await;
    let Ok((config, thread)) = read else {
        return Err(localized(
            codes::SETTINGS_UNAVAILABLE,
            keys::SETTINGS_UNAVAILABLE,
            &[],
        ));
    };
    Ok(SafetyInputs {
        general,
        global_scope: ScopeValue::from(&config.access_scope),
        thread,
        terminal_logs_readable: config.agent_reads_user_terminal_logs,
        cli_unattended_profile: config.cli_unattended_profile,
    })
}

/// `settings.safety` 的应答；sidecar 没读到时前三项为 `null`。
pub(super) fn safety_json(inputs: &SafetyInputs) -> Value {
    let general = inputs.general.as_ref();
    let field = |name: &str| general.and_then(|data| data.get(name));
    let untimed = field(SIDECAR_UNTIMED_CATEGORIES)
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(Value::from)
                .collect::<Vec<_>>()
        });
    let (effective, source) = match inputs.thread {
        None | Some(Lookup::FollowGlobal) => (inputs.global_scope, SOURCE_GLOBAL),
        Some(lookup @ Lookup::Thread(_)) => (lookup.resolve(inputs.global_scope), SOURCE_THREAD),
        Some(lookup @ Lookup::Unavailable) => {
            (lookup.resolve(inputs.global_scope), SOURCE_UNAVAILABLE)
        }
    };
    json!({
        "confirmation_enabled": field(SIDECAR_CONFIRMATION).and_then(Value::as_bool),
        "approval_timeout_seconds": field(SIDECAR_APPROVAL_TIMEOUT).and_then(Value::as_u64),
        "untimed_card_categories": untimed,
        "access_scope": {
            "global": inputs.global_scope.as_str(),
            "effective": effective.as_str(),
            "source": source,
        },
        "terminal_logs_readable": inputs.terminal_logs_readable,
        CLI_UNATTENDED_PROFILE: inputs.cli_unattended_profile.profile(),
    })
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
