//! SQLite 文件名、表名与 schema 版本常量（单一来源）。

/// 机器级库，位于 `config_dir`。
pub const SYSTEM_DB_FILE: &str = "system.db";

/// 每用户库，位于 `user_root`。
pub const USER_DB_FILE: &str = "user.db";

/// `user.db` 日志模式：WAL 让读不阻塞写、写不阻塞读，避免多个短连接在默认 rollback
/// journal 下互相等锁。持久化在库文件里，只需开库时确认一次。
pub const USER_DB_JOURNAL_MODE: &str = "wal";

/// `user.db` 同步级别：WAL 下 NORMAL 不会损坏库，只可能在断电时丢最后几个事务。
/// 按连接生效，每次开库都要设。
pub const USER_DB_SYNCHRONOUS: &str = "NORMAL";

/// `user.db` 的 `journal_size_limit`（字节，按连接生效）：checkpoint 把 WAL 写回主库后，
/// -wal 文件截到这个大小以内，不再一直停在历史峰值。开库时 -wal 已超过它就先做一次
/// TRUNCATE checkpoint（见 `user_db_wal::limit_wal`）。
pub const USER_DB_JOURNAL_SIZE_LIMIT: i64 = 64 * 1024 * 1024;

/// 开 `user.db` 总耗时达到这个值打 warn 分段日志（稳态开库只要几毫秒，等锁时才会到这里）。
pub const USER_DB_OPEN_SLOW_WARN: std::time::Duration = std::time::Duration::from_millis(300);
/// 开库分段日志的 key 与段名。
pub const USER_DB_OPEN_TIMING_KEY: &str = "storage.user_db_open";
pub const USER_DB_OPEN_PHASE_MIGRATE: &str = "open_migrate";
pub const USER_DB_OPEN_PHASE_WAL: &str = "wal_apply";
pub const USER_DB_OPEN_PHASE_LEGACY_IMPORT: &str = "legacy_import";
pub const USER_DB_OPEN_PHASE_SCHEMA: &str = "schema_verify";
pub const USER_DB_OPEN_PHASE_SWEEP: &str = "first_open_sweep";

/// 热读路径复用 `user.db` 连接（见 `user_db_pool`）。置 false 即退回每次 `open_user_db`。
pub const USER_DB_POOL_ENABLED: bool = true;
/// 每个库最多留几条空闲连接：热路径并发通常 1～3 条，再多只是占着文件句柄。
pub const USER_DB_POOL_MAX_IDLE: usize = 4;
/// 池里最多记几个库，满了腾掉最久没借过的。生产同时只有当前账号（认领时外加设备根）一两个；
/// 上限防的是单测进程里成百上千个临时 user_root 各留着连接，把文件句柄耗光。
pub const USER_DB_POOL_MAX_ROOTS: usize = 8;
/// 空闲连接超过这个时长就关掉（任何一次借用都会顺带清扫所有库）：漏调 evict 时，最多这么久
/// 后 user.db 的句柄也会放开。
pub const USER_DB_POOL_IDLE_TTL: std::time::Duration = std::time::Duration::from_secs(60);

/// `app_meta` 表名。
pub const TABLE_APP_META: &str = "app_meta";

/// `app_meta` 中 schema 版本键。
pub const APP_META_KEY_SCHEMA_VERSION: &str = "schema_version";

/// 长期记忆条目表：个人记忆与项目记忆统一存入每用户 `user.db`。
pub const TABLE_MEMORY_ENTRY: &str = "memory_entry";

/// 旧 Markdown 记忆文件导入记录表，保证迁移幂等。
pub const TABLE_MEMORY_IMPORT: &str = "memory_import";

/// 长期记忆不可变修订快照表。
pub const TABLE_MEMORY_ENTRY_REVISION: &str = "memory_entry_revision";

/// 长期记忆操作审计表；刻意不保存正文。
pub const TABLE_MEMORY_ENTRY_AUDIT: &str = "memory_entry_audit";

/// 长期记忆全文索引虚表。
pub const TABLE_MEMORY_ENTRY_FTS: &str = "memory_entry_fts";

/// 长期记忆按作用域/项目/时间读取的索引。
pub const INDEX_MEMORY_SCOPE_WORKSPACE_CREATED: &str = "idx_memory_scope_workspace_created";

/// 长期记忆按作用域/项目/种类读取的索引（注入时分别取深刻与经验）。
pub const INDEX_MEMORY_SCOPE_WORKSPACE_KIND: &str = "idx_memory_scope_workspace_kind";

/// 乐观并发控制冲突错误码。
#[cfg(test)]
pub const MEMORY_ERROR_REVISION_CONFLICT: &str = "MEMORY_REVISION_CONFLICT";

/// 工作区根目录下的项目标记文件名。
pub const WORKSPACE_MARKER_FILE: &str = crate::product::WORKSPACE_MARKER_FILE;

/// 工作区 / projects_home 下的 StablEdge 私有数据目录名（存放缓存/状态等
/// 非用户资产；对 agent 不可见，由 fs_guard 的 private-data 拦截隐藏）。
pub const STABLEDGE_DATA_DIR: &str = crate::product::PROJECT_DATA_DIR;

/// 系统级屏蔽条目：即便文件树展示其它隐藏文件，这些工作区/系统文件也永不展示。
pub const SYSTEM_HIDDEN_ENTRIES: [&str; 2] = [WORKSPACE_MARKER_FILE, STABLEDGE_DATA_DIR];

/// 默认 Projects home 相对 `~/StablEdge` 的段名。
pub const PROJECTS_HOME_DIR: &str = "Projects";

/// StablEdge 用户可见根目录名（与 knowledge base 同级）。
pub const STABLEDGE_HOME_DIR: &str = crate::product::PRODUCT_DIR;

/// 默认知识库相对 `~/StablEdge` 的段名（与前端 `KNOWLEDGE_BASE_SEGMENTS` 一致）。
pub const KNOWLEDGE_BASE_DIR: &str = "KnowledgeBase";

/// 本地模型核心（StablEdge Me）的数据目录段名，位于 `<user_root>` 下。
pub const ME_CORE_DIR: &str = "me-core";
/// 本地模型核心的配置文件名（Agent 可改）。
pub const ME_CORE_CONFIG_FILE: &str = "config.yaml";
/// 本地模型核心的供应商插件目录名（Agent 可改）。
pub const ME_CORE_PROVIDERS_DIR: &str = "providers";

/// 最近工作区列表上限：`list_workspaces` 保留全部置顶项后，用最近项补足到此上限。
pub const RECENT_WORKSPACES_MAX: usize = 10;

/// `.sd` 标记文件格式版本。
pub const SD_MARKER_VERSION: u32 = 1;

/// workspace.kind：本地项目（默认）。
pub const WORKSPACE_KIND_LOCAL: &str = "local";

/// workspace.kind：SSH 远程项目（path 存远端绝对路径，关联 ssh_profile_id）。
pub const WORKSPACE_KIND_SSH: &str = "ssh";

/// workspace.kind：多项目联调组（composite）。`path` 存排序第一项 path 以兼容
/// 旧读取；成员清单在 `workspace_member` 表。
pub const WORKSPACE_KIND_COMPOSITE: &str = "composite";

/// 联调组成员数下限：不足 2 个项目谈不上"联调"。
pub const COMPOSITE_MIN_MEMBERS: usize = 2;

/// 联调组成员数上限：约束向导与 CRUD，防止 allowlist / prompt 无界膨胀。
pub const COMPOSITE_MAX_MEMBERS: usize = 8;

/// 联调组成员名（跨根别名 `成员名:/相对路径` 的左部）最小长度：
/// 双字符起步，天然排除 Windows 盘符（`C:/`）造成的别名歧义。
pub const COMPOSITE_MEMBER_NAME_MIN_CHARS: usize = 2;

/// 联调组成员名最大长度（UI 展示与 prompt 预算约束）。
pub const COMPOSITE_MEMBER_NAME_MAX_CHARS: usize = 64;

/// 联调组成员职责描述最大长度（进 system prompt，须有界）。
pub const COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS: usize = 200;

/// 成员名中禁止出现的字符：路径分隔符与别名分隔符（`:`），避免
/// `成员名:/相对路径` 解析歧义。
pub const COMPOSITE_MEMBER_NAME_FORBIDDEN_CHARS: [char; 3] = [':', '/', '\\'];
