//! 存储与更新说明（方案 C 支 9b，终端命令 `/storage`、`/changelog`）：存储占用、数据位置与迁移、清理与保留天数、
//! 更新说明。
//!
//! 业务全部复用不门控的宿主主体（图形版设置 › 存储调的是同一份），这里只取参数、做宿主侧确认、把服务层的错误
//! 收成带语言键的错误：
//!
//! | 方法族 | 主体 |
//! |---|---|
//! | `storage.usage` / `storage.locations.get` | `commands::storage::admin_core`（[`usage`]） |
//! | `storage.locations.migrate*` | `commands::storage::admin_core::migrate`（[`migrate`]） |
//! | `storage.cleanup.*` / `storage.budget.set` | `agent_output_core`、`git_worktree::sandbox`、`settings_core`（[`cleanup`]） |
//! | `changelog.*` | `commands::changelog_core`（[`changelog`]） |
//!
//! 写操作先签当前账号的作用域令牌再拿写守卫（`manage::write_guard`）。线上常量在 [`names`]。

use serde_json::Value;

use super::manage::host_error;
use super::mobile::keys::BUSY;
use super::protocol::{codes, BridgeError, BridgeResult};
use super::text::localized;
use crate::commands::error::SerializableError;
use crate::commands::storage::admin_core::codes as migrate_codes;
use crate::host::context::HostContext;

#[path = "protocol_storage.rs"]
mod names;
use names::methods;

#[path = "storage_changelog.rs"]
mod changelog;
#[path = "storage_cleanup.rs"]
mod cleanup;
#[path = "storage_migrate.rs"]
mod migrate;
#[path = "storage_usage.rs"]
mod usage;

/// 本族的文案键（`tui.json` 的 `bridge.storage` 组）。
pub(super) mod text_keys {
    /// `{{from}}`、`{{to}}`：知识库迁移前的确认（旧目录改名留作备份）。
    pub const MIGRATE_KB_CONFIRM: &str = "tui:bridge.storage.migrateKbConfirm";
    /// `{{from}}`、`{{to}}`、`{{count}}`：插件数据迁移前的确认（插件先停后起，旧目录删除）。
    pub const MIGRATE_PLUGIN_DATA_CONFIRM: &str = "tui:bridge.storage.migratePluginDataConfirm";
    /// `{{count}}`、`{{date}}`：清过期产出前的确认。
    pub const CLEANUP_OUTPUTS_CONFIRM: &str = "tui:bridge.storage.cleanupOutputsConfirm";
    /// `{{count}}`：清无主影子仓库前的确认。
    pub const CLEANUP_ORPHANS_CONFIRM: &str = "tui:bridge.storage.cleanupOrphansConfirm";
    /// `{{expected}}`：确认文字不一致。
    pub const CONFIRM_TEXT_MISMATCH: &str = "tui:bridge.storage.confirmTextMismatch";
    /// 迁移预览过期或数据位置已经变了（与插件包预览同一句）。
    pub const STALE: &str = "tui:bridge.manage.stale";
    /// `{{version}}`：没有这个版本的更新说明。
    pub const CHANGELOG_NOT_FOUND: &str = "tui:bridge.storage.changelogNotFound";
    /// 迁移细分码的文案（键尾与码一一对应，见 [`super::migrate_error_key`]）。
    pub const MIGRATE_KIND_UNSUPPORTED: &str = "tui:bridge.storage.migrate.kindUnsupported";
    pub const MIGRATE_TARGET_NESTED: &str = "tui:bridge.storage.migrate.targetNested";
    pub const MIGRATE_TARGET_NOT_EMPTY: &str = "tui:bridge.storage.migrate.targetNotEmpty";
    pub const MIGRATE_VERIFY_FAILED: &str = "tui:bridge.storage.migrate.verifyFailed";
    /// `{{count}}`：有对话在跑。
    pub const MIGRATE_BUSY: &str = "tui:bridge.storage.migrate.busy";
    pub const MIGRATE_IN_PROGRESS: &str = "tui:bridge.storage.migrate.inProgress";
    /// 设置写入（§90）的三句，与 `settings.*.set` 共用。
    pub const SETTINGS_OUT_OF_RANGE: &str = "tui:bridge.settings.outOfRange";
    pub const SETTINGS_INVALID: &str = "tui:bridge.settings.invalid";
    pub const SETTINGS_WRITE_FAILED: &str = "tui:bridge.settings.writeFailed";
}

/// 确认卡里要用户照抄的文字的字段名。
const FIELD_CONFIRM_TEXT: &str = "confirm_text";
/// 服务层错误的补充信息（`SerializableError.details`）并进错误对象时的字段名。
const FIELD_DETAILS: &str = "details";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    matches!(
        method,
        methods::STORAGE_USAGE
            | methods::STORAGE_LOCATIONS_GET
            | methods::STORAGE_LOCATIONS_MIGRATE_PREVIEW
            | methods::STORAGE_LOCATIONS_MIGRATE
            | methods::STORAGE_CLEANUP_PREVIEW
            | methods::STORAGE_CLEANUP_RUN
            | methods::STORAGE_BUDGET_SET
            | methods::CHANGELOG_LIST
            | methods::CHANGELOG_GET
    )
}

/// 本族报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 4] {
    names::CAPABILITIES
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::STORAGE_USAGE => usage::usage().await,
        methods::STORAGE_LOCATIONS_GET => usage::locations().await,
        methods::STORAGE_LOCATIONS_MIGRATE_PREVIEW => migrate::preview(params).await,
        methods::STORAGE_LOCATIONS_MIGRATE => migrate::apply(params).await,
        methods::STORAGE_CLEANUP_PREVIEW => cleanup::preview(params).await,
        methods::STORAGE_CLEANUP_RUN => cleanup::run(params).await,
        methods::STORAGE_BUDGET_SET => cleanup::budget_set(params).await,
        methods::CHANGELOG_LIST => changelog::list(),
        _ => changelog::get(params),
    }
}

/// 进程级 `HostContext`（setup 之后才会有请求进来；万一还没装好按「宿主没就绪」回）。
fn host_ctx() -> Result<&'static HostContext, BridgeError> {
    crate::host::context().map_err(|error| {
        tracing::warn!(%error, "tui storage: host context unavailable");
        localized(codes::NOT_READY, BUSY, &[])
    })
}

/// 迁移细分码对应的文案键；别的码没有（原样透传服务层的 `message`）。
fn migrate_error_key(code: &str) -> Option<&'static str> {
    match code {
        migrate_codes::STORAGE_MIGRATE_KIND_UNSUPPORTED => {
            Some(text_keys::MIGRATE_KIND_UNSUPPORTED)
        }
        migrate_codes::STORAGE_MIGRATE_TARGET_NESTED => Some(text_keys::MIGRATE_TARGET_NESTED),
        migrate_codes::STORAGE_MIGRATE_TARGET_NOT_EMPTY => {
            Some(text_keys::MIGRATE_TARGET_NOT_EMPTY)
        }
        migrate_codes::STORAGE_MIGRATE_VERIFY_FAILED => Some(text_keys::MIGRATE_VERIFY_FAILED),
        migrate_codes::STORAGE_MIGRATE_BUSY => Some(text_keys::MIGRATE_BUSY),
        migrate_codes::STORAGE_MIGRATE_IN_PROGRESS => Some(text_keys::MIGRATE_IN_PROGRESS),
        _ => None,
    }
}

/// 服务层错误透传：code 不变；迁移细分码换成带语言键的错误；带上服务层的 `details`。
fn service_error(error: SerializableError) -> BridgeError {
    let details = error
        .details
        .as_ref()
        .and_then(|details| serde_json::to_value(details).ok());
    let running = error
        .details
        .as_ref()
        .and_then(|details| details.running_thread_ids.as_ref())
        .map_or(0, Vec::len)
        .to_string();
    let bridged = match migrate_error_key(&error.code) {
        Some(key) => {
            tracing::warn!(code = %error.code, message = %error.message, "tui storage: service error");
            localized(&error.code, key, &[("count", &running)])
        }
        None => host_error(error),
    };
    match details {
        Some(details) => bridged.with_field(FIELD_DETAILS, details),
        None => bridged,
    }
}

/// 带了 `confirm: true` 没有。
fn confirmed(params: &Value) -> bool {
    params.get(names::params::CONFIRM).and_then(Value::as_bool) == Some(true)
}

/// 没确认时的应答：什么都不做，附上确认卡要显示的概要（`field` → `summary`）；要照抄文字时另带 `confirm_text`。
fn confirm_card(
    prompt: &str,
    prompt_params: &[(&str, &str)],
    field: &str,
    summary: Value,
    confirm_text: Option<&str>,
) -> BridgeError {
    let card = localized(
        super::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED,
        prompt,
        prompt_params,
    )
    .with_field(field, summary);
    match confirm_text {
        Some(text) => card.with_field(FIELD_CONFIRM_TEXT, text),
        None => card,
    }
}

/// 照抄的确认文字对不对：去掉首尾空白后与 `expected` 一字不差。
fn check_confirm_text(params: &Value, expected: &str) -> Result<(), BridgeError> {
    let given = params
        .get(names::params::CONFIRM_TEXT)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if given == expected.trim() {
        return Ok(());
    }
    Err(localized(
        super::projects::names::codes::CONFIRM_TEXT_MISMATCH,
        text_keys::CONFIRM_TEXT_MISMATCH,
        &[("expected", expected)],
    ))
}

#[cfg(test)]
#[path = "storage_tests.rs"]
mod tests;
