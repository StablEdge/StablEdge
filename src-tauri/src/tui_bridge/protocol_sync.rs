//! 任务同步、接单设置、外部来源、密钥分组与对话定时（方案 C t1e）的线上常量：方法名与桥自己的
//! 错误码（`docs/error-codes.md` §79）。经 `protocol::sync` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明。分派在 `tui_bridge/manage/sync.rs`。
//!
//! 共同约定：写操作签当前账号的作用域令牌，签不出回 `TUI_BRIDGE_NOT_READY`；服务层错误原样透传
//! （`ISSUE_SYNC_*`、`ISSUE_INTAKE_*`、`SECRET_ENV_GROUP_*`、`SCHEDULE_*` / `THREAD_SCHEDULE_*` 等）。
//! 列表一律包成 `{items: [..]}`；任务同步、接单、外部来源的条目字段同图形版 DTO（camelCase），
//! 对话定时的条目字段同图形版 DTO（snake_case）。凭据、密钥的值任何应答里都不带。

/// 方法名。
pub(super) mod methods {
    /// 任务同步平台（能力 `issue_sync.manage`）：`{}`，回 `{items: [{platform, available, credentialFields, storedFields, binding?, pendingOutbox, failedOutbox, lastErrorCode?, lastPullAt?, option_keys, typed_option, token_options}]}`。`storedFields` 只有字段名，不带值。后三个是桥追加的：`option_keys` 是除目标外要填的绑定选项键（取自平台表，同图形版），`typed_option` 是其中可用 `issue_sync.work_item_types` 列出来选的那个键（没有为 `null`），`token_options` 是已有绑定的凭证类型选项（列类型时带上，保存时并进新选项）。老宿主没有这三个字段，客户端就不给编辑选项。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_PLATFORMS: &str = "issue_sync.platforms";
    /// 写入平台凭据（写）：`{platform, fields: {字段名: 值}}`，回 `{}`。值只进系统钥匙串，日志与应答都不带；空串字段保持原值。
    pub const ISSUE_SYNC_CREDENTIALS_SAVE: &str = "issue_sync.credentials.save";
    /// 断开平台（写，破坏性）：`{platform, confirm: true}`，删凭据并停用同步，映射与回执保留，回 `{}`。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_DISCONNECT: &str = "issue_sync.disconnect";
    /// 校验连接（联网，只核对作用域不持锁）：`{platform, target, options?: {}}`，回 `{ok, missingPermissions, ...}`（同图形版）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_VERIFY: &str = "issue_sync.verify";
    /// 可选的仓库 / 空间（联网）：`{platform, options?: {}}`，回 `{items: [{target, label}]}`（`IssueSyncTargetOption`）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_TARGETS: &str = "issue_sync.targets";
    /// 可选的工作项类型（联网）：`{platform, target, options?: {}}`（`options` 带平台条目里的 `token_options`），回 `{items: [{target, label}]}`，`target` 就是类型键。平台没有工作项类型时回服务层原码。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_WORK_ITEM_TYPES: &str = "issue_sync.work_item_types";
    /// 保存绑定（写）：参数就是图形版的 `IssueSyncBindingInput`（`{platform, target, options, enabled, baseRevision}`），回 `IssueSyncBinding`。基准版本对不上回服务层的 `ISSUE_SYNC_CONFLICT`，客户端重拉再改。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_BINDING_SAVE: &str = "issue_sync.binding.save";
    /// 同步冲突提示（外部改了镜像字段，已按本机覆盖）：`{}`，回 `{items: [{id, issueId, platform, externalId, link?, detail, at}]}`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_CONFLICTS: &str = "issue_sync.conflicts";
    /// 关掉一条冲突提示（写）：`{id}`，回 `{}`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_CONFLICT_DISMISS: &str = "issue_sync.conflict_dismiss";
    /// 失败的出站项放回待发（写）：`{platform}`，回 `{count}`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC_RETRY: &str = "issue_sync.retry";
    /// 接单设置（能力 `intake.manage`）：`{}`，回 `IntakeSettingsView`（`{settings, teamEdition, ...}`，回写凭据只给来源、不带令牌）。
    pub const INTAKE_SETTINGS_GET: &str = "intake.settings.get";
    /// 保存接单设置（写）：参数就是 `IntakeSettings`（先 `intake.settings.get` 拿到整份再改），回 `IntakeSettingsView`。提醒名单与外部来源开关沿用已存的。
    pub const INTAKE_SETTINGS_SAVE: &str = "intake.settings.save";
    /// 校验接单来源连接（联网）：`{source}`（来源 id），回 `{ok, missing, ...}`（同图形版，不带凭据）。
    pub const INTAKE_CHECK: &str = "intake.check";
    /// 立即拉一轮（写）：`{}`，回 `{}`。
    pub const INTAKE_POLL_NOW: &str = "intake.poll_now";
    /// 外部任务来源及同步状态（能力 `intake.manage`）：`{}`，回 `{items: [{source, catalogId, kind, enabled, lastPullAt?, nextPullAt?, pullFailures, lastErrorCode?, lastCount, pausedAuth}]}`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const EXT_SOURCE_STATUS: &str = "ext_source.status";
    /// 开关一个外部来源（写）：`{source, enabled}`，回这一项的状态。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const EXT_SOURCE_SET_ENABLED: &str = "ext_source.set_enabled";
    /// 立即刷新一个外部来源（写）：`{source}`，回 `{}`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const EXT_SOURCE_REFRESH: &str = "ext_source.refresh";
    /// 密钥变量与分组（能力 `secret_env.groups`）：`{}`，回 `{items: [{name, description, group?, group_id?, available, source?}]}`，不带值。
    pub const SECRET_GROUP_LIST: &str = "secret_env.group.list";
    /// 组改名（写）：`{group_id, name}`，回同 `secret_env.group.list`。重名回 `SECRET_ENV_GROUP_NAME_TAKEN`。
    pub const SECRET_GROUP_RENAME: &str = "secret_env.group.rename";
    /// 移动变量（写）：`{names: [..], group_id?, group?}`。给 `group_id` 移进这个已有的组（不存在回 `SECRET_ENV_GROUP_NOT_FOUND`）；只给 `group` 按名字找、没有就新建；都不给移到未分组。回同 `secret_env.group.list`。
    pub const SECRET_GROUP_MOVE: &str = "secret_env.group.move";
    /// 解散组（写，破坏性）：`{group_id, confirm: true}`，成员回到未分组，变量值保留，回同 `secret_env.group.list`。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const SECRET_GROUP_DISSOLVE: &str = "secret_env.group.dissolve";
    /// 对话定时列表（能力 `schedules.manage`）：`{thread_id?, include_inactive?: bool}`（不给 `thread_id` 列全部），回 `{items: [ThreadScheduleDto]}`，按下次到期升序。
    pub const SCHEDULES_LIST: &str = "schedules.list";
    /// 暂停 / 恢复（写）：`{id, paused}`，回这一项的 `ThreadScheduleDto`。
    pub const SCHEDULES_SET_PAUSED: &str = "schedules.set_paused";
    /// 取消（写）：`{id}`，回 `{}`。已取消或不存在按成功处理。
    pub const SCHEDULES_CANCEL: &str = "schedules.cancel";
    /// 删除（写，破坏性）：`{id, confirm: true}`，连同运行记录一起删，对话消息不动，回 `{}`。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const SCHEDULES_DELETE: &str = "schedules.delete";
    /// 运行记录分页：`{unread_only?: bool, limit?: 数字, before?: 数字}`，回 `RunsPage`（`{items, next_before?, unread_total}`）。
    pub const SCHEDULES_RUNS: &str = "schedules.runs";
    /// 标为已读（写）：`{run_ids: [..]}`（空数组 = 全部），回 `{count}`。
    pub const SCHEDULES_MARK_READ: &str = "schedules.mark_read";
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致）。
pub(super) mod capabilities {
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ISSUE_SYNC: &str = "issue_sync.manage";
    pub const INTAKE: &str = "intake.manage";
    pub const SECRET_GROUPS: &str = "secret_env.groups";
    pub const SCHEDULES: &str = "schedules.manage";
}

/// 推送事件名：本族不新增事件（写操作的应答里带最新数据，客户端照它刷新）。
pub(super) mod events {}

/// 桥自己的错误码（§79）：本族不新增，确认类复用 §74 的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) mod codes {}
