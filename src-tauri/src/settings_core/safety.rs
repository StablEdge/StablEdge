//! 安全设置的跨存储写入（方案 C N8w）：执行确认开关、等待时间与卡片时限、全局访问范围、终端日志读取、
//! 命令行无人值守权限、单对话访问范围。这几项分属四个存储，没有一个事务能包住，所以按固定顺序写，写到一半失败就停下，
//! 把已写好的字段和失败的那一项交回调用方（桥回 `TUI_BRIDGE_SETTINGS_PARTIAL`）：
//!
//! 1. 执行确认开关：`thread_safety::global::set_global`（PUT sidecar，维护 revision 与 `thread_safety_changed`）；
//! 2. 等待时间、卡片时限：[`super::general::patch`]（PUT sidecar，自己发写后通知）；
//! 3. 全局访问范围、终端日志读取、命令行无人值守权限：[`super::user_config::apply_patch`]（写 user.db，自己发写后通知）；
//! 4. 单对话访问范围：`thread_access_scope::write`（先 `require_thread`，在全局值之后写，「与全局相同即跟随全局」
//!    按新的全局值算）。
//!
//! 前两步走网络、后两步落本地盘，锁的要求不同：调用方在 [`apply_remote`] 之前只核对账号作用域（不持锁过
//! 网络 I/O），在 [`apply_local`] 之前拿账号写锁。补丁里只放真要改的字段（调用方先和当前值比过），
//! 第 1、4 步写成功后在这里发 [`notify::changed`]，它们各自的专用事件照旧由写入函数发。

use serde_json::{Map, Value};

use super::general::{self, GeneralError};
use super::user_config::{self, UserConfigPatch, UserConfigPatchError};
use super::{notify, SettingsInitiator};
use crate::channel::config::RemotePermission;
use crate::host::context::HostContext;
use crate::thread_access_scope::write::{self as scope_write, WriteOp, WriteRequest};
use crate::thread_access_scope::ScopeValue;
use crate::thread_safety::write::WriteError as ConfirmationError;
use crate::thread_safety::{Initiator, Level};
use crate::tui_bridge::protocol_settings_write::sections;

/// 本 section 的字段名（终端协议、`applied`、`settings_changed.fields` 都用它）。
pub(crate) mod fields {
    pub(crate) const CONFIRMATION_ENABLED: &str = "confirmation_enabled";
    pub(crate) const APPROVAL_TIMEOUT_SECONDS: &str =
        crate::settings_core::general::fields::APPROVAL_TIMEOUT_SECONDS;
    pub(crate) const UNTIMED_CARD_CATEGORIES: &str =
        crate::settings_core::general::fields::UNTIMED_CARD_CATEGORIES;
    pub(crate) const ACCESS_SCOPE: &str = crate::settings_core::user_config::fields::ACCESS_SCOPE;
    pub(crate) const TERMINAL_LOGS_READABLE: &str = "terminal_logs_readable";
    pub(crate) const CLI_UNATTENDED_PROFILE: &str =
        crate::settings_core::user_config::fields::CLI_UNATTENDED_PROFILE;
    pub(crate) const THREAD_ACCESS_SCOPE: &str = "thread_access_scope";
}

/// 宿主状态还没就绪（单对话那一步）。
const STATE_NOT_READY: &str = "app state is not ready";

/// 一个对话的访问范围改成什么。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ThreadScope {
    pub(crate) thread_id: String,
    pub(crate) scope: ScopeValue,
}

/// 安全设置的部分更新：`None` / 空表 = 不改。
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct SafetyPatch {
    pub(crate) confirmation_enabled: Option<bool>,
    /// 交给通用设置的字段（等待时间、卡片时限），键是 sidecar 字段名。
    pub(crate) general: Map<String, Value>,
    pub(crate) access_scope: Option<ScopeValue>,
    pub(crate) terminal_logs_readable: Option<bool>,
    pub(crate) cli_unattended_profile: Option<RemotePermission>,
    pub(crate) thread: Option<ThreadScope>,
}

/// 哪一步失败、原本的错误（结构化，桥自己映射码）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SafetyStepError {
    Confirmation(ConfirmationError),
    General(GeneralError),
    UserConfig(UserConfigPatchError),
    Thread(scope_write::WriteError),
}

/// 写到一半失败：`applied` 已写好（按写入顺序），`field` 是失败那一步的第一个字段。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SafetyFailure {
    pub(crate) applied: Vec<&'static str>,
    pub(crate) field: &'static str,
    pub(crate) error: SafetyStepError,
}

/// 补丁里通用设置那一步的字段（按 [`general::WRITABLE`] 的静态名，顺序固定）。
pub(crate) fn general_fields(patch: &SafetyPatch) -> Vec<&'static str> {
    general::WRITABLE
        .iter()
        .map(|(name, _)| *name)
        .filter(|name| patch.general.contains_key(*name))
        .collect()
}

/// 用户配置那一步的字段。
pub(crate) fn user_config_fields(patch: &SafetyPatch) -> Vec<&'static str> {
    let mut out = Vec::new();
    if patch.access_scope.is_some() {
        out.push(fields::ACCESS_SCOPE);
    }
    if patch.terminal_logs_readable.is_some() {
        out.push(fields::TERMINAL_LOGS_READABLE);
    }
    if patch.cli_unattended_profile.is_some() {
        out.push(fields::CLI_UNATTENDED_PROFILE);
    }
    out
}

fn fail(applied: Vec<&'static str>, field: &'static str, error: SafetyStepError) -> SafetyFailure {
    SafetyFailure {
        applied,
        field,
        error,
    }
}

/// 第 1、2 步（走网络）：执行确认开关 → 通用设置。回已写好的字段。
pub(crate) async fn apply_remote(
    ctx: &HostContext,
    patch: &SafetyPatch,
    initiator: SettingsInitiator,
) -> Result<Vec<&'static str>, SafetyFailure> {
    let mut applied = Vec::new();
    if let Some(enabled) = patch.confirmation_enabled {
        let field = fields::CONFIRMATION_ENABLED;
        let Some(state) = ctx.try_state() else {
            let error = ConfirmationError::Global(STATE_NOT_READY.to_owned());
            return Err(fail(applied, field, SafetyStepError::Confirmation(error)));
        };
        let level = Level::from_enabled(enabled);
        if let Err(error) =
            crate::thread_safety::global::set_global(state, level, Initiator::Desktop, None).await
        {
            return Err(fail(applied, field, SafetyStepError::Confirmation(error)));
        }
        notify::changed(ctx, sections::SAFETY, &[field], initiator);
        applied.push(field);
    }
    let general_names = general_fields(patch);
    if let Some(first) = general_names.first().copied() {
        if let Err(error) = general::patch(ctx, patch.general.clone(), None, initiator).await {
            return Err(fail(applied, first, SafetyStepError::General(error)));
        }
        applied.extend(general_names);
    }
    Ok(applied)
}

/// 第 3、4 步（落本地盘，调用方持账号写锁）：用户配置 → 单对话访问范围。`applied` 接着
/// [`apply_remote`] 的结果往后加。
pub(crate) async fn apply_local(
    ctx: &HostContext,
    patch: &SafetyPatch,
    initiator: SettingsInitiator,
    mut applied: Vec<&'static str>,
) -> Result<Vec<&'static str>, SafetyFailure> {
    let config_names = user_config_fields(patch);
    if let Some(first) = config_names.first().copied() {
        let config_patch = UserConfigPatch {
            access_scope: patch.access_scope.map(Into::into),
            agent_reads_user_terminal_logs: patch.terminal_logs_readable,
            cli_unattended_profile: patch.cli_unattended_profile,
            ..UserConfigPatch::default()
        };
        if let Err(error) = user_config::apply_patch(ctx, config_patch, initiator).await {
            return Err(fail(applied, first, SafetyStepError::UserConfig(error)));
        }
        applied.extend(config_names);
    }
    if let Some(thread) = &patch.thread {
        let field = fields::THREAD_ACCESS_SCOPE;
        if let Err(error) = write_thread(ctx, thread).await {
            return Err(fail(applied, field, SafetyStepError::Thread(error)));
        }
        notify::changed(ctx, sections::SAFETY, &[field], initiator);
        applied.push(field);
    }
    Ok(applied)
}

/// 单对话那一步：只认库里存在的真实对话，再走唯一写入入口（它自己广播 `thread_access_scope_changed`）。
async fn write_thread(
    ctx: &HostContext,
    thread: &ThreadScope,
) -> Result<(), scope_write::WriteError> {
    let state = ctx
        .try_state()
        .ok_or_else(|| scope_write::WriteError::Storage(STATE_NOT_READY.to_owned()))?;
    scope_write::require_thread(&state.user_root(), &thread.thread_id)?;
    let request = WriteRequest {
        thread_id: thread.thread_id.clone(),
        op: WriteOp::Set(thread.scope),
    };
    scope_write::write(state, request).await.map(|_| ())
}

#[cfg(test)]
#[path = "safety_tests.rs"]
mod tests;
