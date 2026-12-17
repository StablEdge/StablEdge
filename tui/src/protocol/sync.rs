//! 任务同步、接单设置、外部来源、密钥分组与对话定时（方案 C t1e）的桥方法名，值与宿主
//! `tui_bridge/protocol_sync.rs` 逐字一致（参数和应答见那里的文档）。能力串在 [`super::host_info`]。
//!
//! 列表一律包在 `{items: [..]}` 里；写操作回 `{}`、`{count}` 或最新的那一项。本族不推事件：
//! 写完由面板自己重拉。

/// 平台列表（含凭据是否已存、绑定、出站积压）。
pub const ISSUE_SYNC_PLATFORMS: &str = "issue_sync.platforms";
/// 写入平台凭据（值只进宿主的系统钥匙串）。
pub const ISSUE_SYNC_CREDENTIALS_SAVE: &str = "issue_sync.credentials.save";
/// 断开平台（破坏性，要带 `confirm: true`）。
pub const ISSUE_SYNC_DISCONNECT: &str = "issue_sync.disconnect";
pub const ISSUE_SYNC_VERIFY: &str = "issue_sync.verify";
pub const ISSUE_SYNC_TARGETS: &str = "issue_sync.targets";
/// 可选的工作项类型（`{platform, target, options}`，回 `{items: [{target, label}]}`）。
pub const ISSUE_SYNC_WORK_ITEM_TYPES: &str = "issue_sync.work_item_types";
pub const ISSUE_SYNC_BINDING_SAVE: &str = "issue_sync.binding.save";
pub const ISSUE_SYNC_CONFLICTS: &str = "issue_sync.conflicts";
pub const ISSUE_SYNC_CONFLICT_DISMISS: &str = "issue_sync.conflict_dismiss";
pub const ISSUE_SYNC_RETRY: &str = "issue_sync.retry";
pub const INTAKE_SETTINGS_GET: &str = "intake.settings.get";
/// 参数是整份设置（先 `intake.settings.get` 拿到再改）。
pub const INTAKE_SETTINGS_SAVE: &str = "intake.settings.save";
pub const INTAKE_CHECK: &str = "intake.check";
pub const INTAKE_POLL_NOW: &str = "intake.poll_now";
pub const EXT_SOURCE_STATUS: &str = "ext_source.status";
pub const EXT_SOURCE_SET_ENABLED: &str = "ext_source.set_enabled";
pub const EXT_SOURCE_REFRESH: &str = "ext_source.refresh";
/// 密钥变量与分组（不带值）。
pub const SECRET_GROUP_LIST: &str = "secret_env.group.list";
pub const SECRET_GROUP_RENAME: &str = "secret_env.group.rename";
pub const SECRET_GROUP_MOVE: &str = "secret_env.group.move";
/// 解散组（破坏性，要带 `confirm: true`）。
pub const SECRET_GROUP_DISSOLVE: &str = "secret_env.group.dissolve";
pub const SCHEDULES_LIST: &str = "schedules.list";
pub const SCHEDULES_SET_PAUSED: &str = "schedules.set_paused";
pub const SCHEDULES_CANCEL: &str = "schedules.cancel";
/// 删除（破坏性，要带 `confirm: true`）。
pub const SCHEDULES_DELETE: &str = "schedules.delete";
pub const SCHEDULES_RUNS: &str = "schedules.runs";
pub const SCHEDULES_MARK_READ: &str = "schedules.mark_read";

/// 参数与应答里的字段名。
pub mod fields {
    pub const ITEMS: &str = "items";
    pub const CONFIRM: &str = "confirm";
    pub const PLATFORM: &str = "platform";
    pub const FIELDS: &str = "fields";
    pub const TARGET: &str = "target";
    pub const OPTIONS: &str = "options";
    pub const ENABLED: &str = "enabled";
    pub const BASE_REVISION: &str = "baseRevision";
    pub const ID: &str = "id";
    pub const SOURCE: &str = "source";
    pub const SETTINGS: &str = "settings";
    pub const MODE: &str = "mode";
    pub const GROUP_ID: &str = "group_id";
    pub const GROUP: &str = "group";
    pub const NAME: &str = "name";
    pub const NAMES: &str = "names";
    pub const THREAD_ID: &str = "thread_id";
    pub const INCLUDE_INACTIVE: &str = "include_inactive";
    pub const PAUSED: &str = "paused";
    pub const UNREAD_ONLY: &str = "unread_only";
    pub const LIMIT: &str = "limit";
    pub const BEFORE: &str = "before";
    pub const RUN_IDS: &str = "run_ids";
    /// 平台条目上宿主追加的绑定选项说明：要填的选项键、其中可列出来选的工作项类型键、
    /// 已有绑定的凭证类型选项。老宿主没有，客户端就不给编辑选项。
    pub const OPTION_KEYS: &str = "option_keys";
    pub const TYPED_OPTION: &str = "typed_option";
    pub const TOKEN_OPTIONS: &str = "token_options";
}
