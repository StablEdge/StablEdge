//! 存储与更新说明（方案 C 支 9b，终端命令 `/storage`、`/changelog`：N13 存储占用、N14 数据位置、N15 清理与
//! 保留天数、N21 更新说明、M17 无主影子仓库）的线上常量：方法名、桥自己的错误码、能力串、参数名。由 `storage.rs`
//! 用 `#[path]` 挂成子模块 `names`，不经 `protocol.rs` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 业务全在不门控的宿主主体里，图形版设置 › 存储调的是同一份：`commands::storage::admin_core`（概览、位置、迁移）、
//! `commands::file_manager::agent_output_core`（过期产出）、`git_worktree::sandbox`（无主影子仓库）、
//! `settings_core::user_config::apply_patch`（保留天数与 AI 运行预算）、`commands::changelog_core`（更新说明）。
//!
//! 两步确认（不带 `confirm` 先回确认卡）复用能力管理面的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`；删了就回不来的
//! （插件数据迁移会删旧目录、清过期产出、清无主影子仓库）另要 `confirm_text`（照抄确认卡里的 `confirm_text`），
//! 不一致回 `TUI_BRIDGE_CONFIRM_TEXT_MISMATCH`（与支 9a 同一个码）。迁移预览过期或数据位置已经变了回
//! `TUI_BRIDGE_MANAGE_STALE`。服务层的错误码原样透传（`STORAGE_MIGRATE_*`、`STORAGE_OP_FAILED`、`AGENT_OUTPUT_*`、
//! `SUBAGENT_*`、`CHANGELOG_READ_FAILED`），错误对象带服务层的 `details`；迁移的细分码另带 `message_key`
//! （`tui:bridge.storage.migrate.*`）。
//!
//! 写后推送：迁移和保留天数、预算的修改由宿主主体发 `settings_changed {section: "storage", fields}`（桥不重复发）；
//! 清理成功后推 `manage_changed {kind: "storage", id: "outputs" | "shadow_orphans"}`，打开着占用面板的客户端重读。

/// 方法名。
pub(super) mod methods {
    /// 存储占用（能力 `storage.usage`）：`{}`。回图形版 `storage_overview` 的全部字段（`total_bytes`、`file_count`、
    /// `conversations_count`、`conversations_bytes`、`worktrees_bytes`、`worktrees_git_bytes`、`database_bytes`、
    /// `cache_bytes`、`plugin_bytes`、`ai_runtime_bytes`、`knowledge_base_bytes`、`other_bytes`、`skipped_entries`、
    /// 各目录路径），另加 `output_retention_days`、`ai_runtime_budget_bytes` 和 `limits`（两项的 `{min, max}`）。
    /// 要遍历整个用户目录，大目录可能要几秒。
    pub const STORAGE_USAGE: &str = "storage.usage";
    /// 数据位置（能力 `storage.locations`）：`{}` → `{user_root, conversations_dir, knowledge_base_path,
    /// plugin_data_path, plugin_data_default}`；`plugin_data_default` 为真表示插件数据目录没单独配过。
    pub const STORAGE_LOCATIONS_GET: &str = "storage.locations.get";
    /// 迁移预览（能力 `storage.locations`）：`{kind, path}`，`kind` 取 `knowledge_base` / `plugin_data`，`path` 是新
    /// 目录的本机绝对路径（原样使用，不自动补子目录名），必须为空目录或不存在。什么都不写。回 `{preview_id, plan,
    /// confirm_text?}`，`plan` 为 `{kind, from, to, unchanged, source_bytes, source_files, running_thread_ids,
    /// plugins_to_restart, old_dir_after}`；`old_dir_after` 为 `backup`（知识库旧目录改名为 `<旧目录>.stabledge-bak-<时间>`）
    /// 或 `delete`（插件数据旧目录删除）。插件数据迁移另带 `confirm_text`（旧目录名）。目标不合法回
    /// `STORAGE_MIGRATE_TARGET_NESTED` / `STORAGE_MIGRATE_TARGET_NOT_EMPTY`，种类不对回 `STORAGE_MIGRATE_KIND_UNSUPPORTED`。
    pub const STORAGE_LOCATIONS_MIGRATE_PREVIEW: &str = "storage.locations.migrate.preview";
    /// 执行迁移（能力 `storage.locations`，写）：`{preview_id, confirm?, confirm_text?}`。预览 10 分钟内有效；过期、
    /// 找不到或预览后数据位置已经变了回 `TUI_BRIDGE_MANAGE_STALE`。没带 `confirm: true` 回
    /// `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（带 `plan`，插件数据另带 `confirm_text`）；插件数据迁移还要 `confirm_text`
    /// 一字不差。有对话在跑回 `STORAGE_MIGRATE_BUSY`（`details.runningThreadIds`），另一次迁移在跑回
    /// `STORAGE_MIGRATE_IN_PROGRESS`。插件数据迁移先停掉启用中的插件，复制核对完再照单重启；写配置之前任何一步失败
    /// 都撤掉本次复制的内容、重启插件、什么都不改。回 `{success, files_moved, unchanged, backup_path, old_dir_left,
    /// plugins_not_restarted}`：`old_dir_left` 有值表示旧目录没能收尾（改名或删除失败，留在原处），
    /// `plugins_not_restarted` 是没能重新启动的插件 id。
    pub const STORAGE_LOCATIONS_MIGRATE: &str = "storage.locations.migrate";
    /// 清理预览（能力 `storage.cleanup`）：`{kinds?}`，`kinds` 是 `outputs` / `shadow_orphans` 的数组，不给两项都算。
    /// 只数不删。回 `{outputs?, shadow_orphans?}`：`outputs` 为 `{retention_days, cutoff_date, dirs, files, bytes,
    /// items: [{thread_id, date, files, bytes}], confirm_text}`（早于 `cutoff_date` 的日期目录会被删，`confirm_text`
    /// 就是 `cutoff_date`）；`shadow_orphans` 为 `{count, total_bytes, failed_count, failed_bytes, gone_count,
    /// gone_bytes, confirm_text}`（`confirm_text` 是个数）。
    pub const STORAGE_CLEANUP_PREVIEW: &str = "storage.cleanup.preview";
    /// 执行清理（能力 `storage.cleanup`，写）：`{kind, confirm?, confirm_text?}`，`kind` 取 `outputs` /
    /// `shadow_orphans`。宿主当场重算清单，不接受客户端的列表；清单为空直接回零结果。没带 `confirm: true` 回
    /// `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（带 `summary` 与 `confirm_text`），`confirm_text` 不一致回
    /// `TUI_BRIDGE_CONFIRM_TEXT_MISMATCH`（跨过零点或个数变了也会不一致，按新确认卡重来）。`outputs` 回
    /// `{deleted_dirs, deleted_files, cutoff_date, failed_dirs}`：单个目录删不掉只跳过并计进 `failed_dirs`，其余照删，
    /// 已删的不可撤销，下次清理会再试；删完同步产物索引失败才整体报 `AGENT_OUTPUT_*`。`shadow_orphans` 回
    /// `{removed, freed_bytes, failed}`。
    pub const STORAGE_CLEANUP_RUN: &str = "storage.cleanup.run";
    /// 改保留天数与 AI 运行预算（能力 `storage.cleanup`，写）：`{output_retention_days?, ai_runtime_budget_bytes?}`，
    /// 至少给一项。与图形版设置 › 存储同一条写入（`apply_patch`）：越界回 `TUI_BRIDGE_SETTINGS_OUT_OF_RANGE`（带
    /// `field`、`min`、`max`），类型不对回 `TUI_BRIDGE_SETTINGS_INVALID`（带 `field`），落盘失败回
    /// `TUI_BRIDGE_SETTINGS_WRITE_FAILED`。成功回 `{output_retention_days, ai_runtime_budget_bytes}`，宿主推
    /// `settings_changed {section: "storage"}`。方法名不用 `settings.storage.set`：`settings.` 前缀归只读设置那一族分派。
    pub const STORAGE_BUDGET_SET: &str = "storage.budget.set";
    /// 更新说明列表（能力 `changelog`）：`{}` → `{current, items: [{version, updated_at}]}`，按语义化版本从新到旧，
    /// `current` 是宿主自己的版本号，`updated_at` 是公告文件的修改时间（Unix 秒，读不到为 0）。打包里没有公告时
    /// `items` 为空。
    pub const CHANGELOG_LIST: &str = "changelog.list";
    /// 一条更新说明（能力 `changelog`）：`{version?}`，不给取最新一条。回 `{version, updated_at, body}`，`body` 是原始
    /// Markdown。没有这个版本（或一条都没有）回 `TUI_BRIDGE_CHANGELOG_NOT_FOUND`。
    pub const CHANGELOG_GET: &str = "changelog.get";
}

/// 桥自己的错误码；服务层的错误照搬它们自己的 code。登记见 `docs/error-codes.md` §91.2。
pub(super) mod codes {
    /// `changelog.get` 要的版本没有公告，或打包里一条公告都没有。错误对象带 `version`（没给时为空串）。
    /// 处理：重新 `changelog.list`，让用户从列表里选。
    pub const CHANGELOG_NOT_FOUND: &str = "TUI_BRIDGE_CHANGELOG_NOT_FOUND";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/storage` 的各子命令和 `/changelog`。
/// 字面值与 tui `protocol/host_info.rs` 逐字一致。
pub(super) const CAPABILITIES: [&str; 4] = [
    "storage.usage",
    "storage.locations",
    "storage.cleanup",
    "changelog",
];

/// 参数名。
pub(super) mod params {
    pub const KIND: &str = "kind";
    pub const KINDS: &str = "kinds";
    pub const PATH: &str = "path";
    pub const PREVIEW_ID: &str = "preview_id";
    pub const CONFIRM: &str = "confirm";
    pub const CONFIRM_TEXT: &str = "confirm_text";
    pub const VERSION: &str = "version";
}

/// `storage.cleanup.*` 的 `kind` 取值，也是 `manage_changed.id`。
pub(super) mod cleanup_kinds {
    /// 过期的 Agent 产出（`conversations/<对话>/out/<日期>`）。
    pub const OUTPUTS: &str = "outputs";
    /// 无主影子仓库（建沙箱失败遗留、项目已不在）。
    pub const SHADOW_ORPHANS: &str = "shadow_orphans";
    pub const ALL: [&str; 2] = [OUTPUTS, SHADOW_ORPHANS];
}

/// `manage_changed` 的 `kind`。
pub(super) mod kinds {
    /// 存储占用变了（清理过）。
    pub const STORAGE: &str = "storage";
}
