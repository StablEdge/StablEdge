//! `user.db` 各版本的纯 SQL 迁移步骤（需要条件判断的步骤在 `migrate`）。

pub(super) const MIGRATE_V0_TO_V1: &str = r"
CREATE TABLE IF NOT EXISTS app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace (
    uuid            TEXT PRIMARY KEY,
    path            TEXT NOT NULL,
    name            TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    last_opened_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_thread (
    workspace_uuid  TEXT NOT NULL,
    thread_id       TEXT NOT NULL,
    PRIMARY KEY (workspace_uuid, thread_id),
    FOREIGN KEY (workspace_uuid) REFERENCES workspace(uuid) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_workspace_thread_thread ON workspace_thread(thread_id);
CREATE TABLE IF NOT EXISTS output (
    id              TEXT PRIMARY KEY,
    workspace_uuid  TEXT,
    thread_id       TEXT NOT NULL,
    rel_path        TEXT NOT NULL,
    kind            TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    FOREIGN KEY (workspace_uuid) REFERENCES workspace(uuid) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_output_thread ON output(thread_id);
CREATE TABLE IF NOT EXISTS runtime_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
";

pub(super) const MIGRATE_V1_TO_V2: &str = r"
CREATE TABLE IF NOT EXISTS thread (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    meta_json   TEXT NOT NULL DEFAULT '{}',
    updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS segment (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL,
    content_json TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_segment_thread ON segment(thread_id);
CREATE TABLE IF NOT EXISTS skill_registry (
    skill_id        TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    ownership       TEXT NOT NULL DEFAULT 'personal',
    billing_tier    TEXT NOT NULL DEFAULT 'free',
    package_path    TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
";

// v3：工作区置顶。列 `is_pinned`（0/1），用于侧栏项目抽屉排序（置顶优先）。
pub(super) const MIGRATE_V2_TO_V3: &str = r"
ALTER TABLE workspace ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0;
";

// v4：用户配置 DB 化，替代 live `preferences.json`。
pub(super) const MIGRATE_V3_TO_V4: &str = r"
CREATE TABLE IF NOT EXISTS user_config (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    config_json TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
";

// v5：会话核心 DB 化。补齐既有 `ThreadInfo` wire shape 需要的列；
// 消息数组沿用 `segment.content_json` 单行 blob，避免前端契约变化。
pub(super) const MIGRATE_V4_TO_V5: &str = r"
ALTER TABLE thread ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE thread ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE thread ADD COLUMN msg_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE thread ADD COLUMN token_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE thread ADD COLUMN summary TEXT;
ALTER TABLE thread ADD COLUMN workspace_uuid TEXT;
CREATE TABLE IF NOT EXISTS thread_backup (
    thread_id    TEXT PRIMARY KEY,
    content_json TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
";

// v6：隐藏线程位。子代理（subagent）执行过程以隐藏 thread 落库（id 前缀
// `subagent-`），`list_threads` 过滤 is_hidden=1，不进侧栏会话列表；既有行
// 默认 0（可见）。回滚口径：旧版本读新库时 SQLite 忽略未知列，安全；
// 降级 SQL（仅手工回滚需要）：ALTER TABLE thread DROP COLUMN is_hidden;
pub(super) const MIGRATE_V5_TO_V6: &str = r"
ALTER TABLE thread ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;
";

// v8：SSH 远程项目连接层。新增 `ssh_profile`（连接配置，密码 / passphrase 只
// 进 OS keyring 不落此表）与 `ssh_known_host`（TOFU 指纹）。两表天然按用户隔离
// （`user.db` 位于 `<config_dir>/tenants/<tenant_id>/users/<user_hash>/`）。
// 回滚口径：旧版本读新库时 SQLite 忽略未知表，安全；手工降级可 DROP 两表。
pub(super) const MIGRATE_V7_TO_V8: &str = r"
CREATE TABLE IF NOT EXISTS ssh_profile (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    host              TEXT NOT NULL,
    port              INTEGER NOT NULL,
    username          TEXT NOT NULL,
    auth_method       TEXT NOT NULL,
    private_key_path  TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ssh_known_host (
    host        TEXT NOT NULL,
    port        INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    key_type    TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    PRIMARY KEY (host, port)
);
";

// v9：远程项目注册。workspace 表加 `kind`（'local' / 'ssh'）做本地 / 远程分流，
// 与 `ssh_profile_id` 关联远端连接。既有行 `kind` 默认 'local'，向后兼容；
// 回滚口径同上，SQLite 忽略未知列。
pub(super) const MIGRATE_V8_TO_V9: &str = r"
ALTER TABLE workspace ADD COLUMN kind TEXT NOT NULL DEFAULT 'local';
ALTER TABLE workspace ADD COLUMN ssh_profile_id TEXT;
";

// v10：skill 注册表 DB 化。v2 建的 `skill_registry`（6 列）是遗留死表——
// 真源一直是 `{user_root}/skills.json`。本版直接 DROP 重建为与
// `commands::skills::db::SkillRow`（33 字段）一一对齐的列集；`name` 为业务
// 主键（所有 skill_db_* 命令按 name 定位），`id` 是本地单调递增序号、
// `uuid` 是本地稳定标识，均由 upsert 合并逻辑分配。旧 `skills.json` 的
// 一次性导入不在迁移链里做（storage 层不依赖 commands 层的 wire shape），
// 而由 `commands::skills::db::open_skill_conn` 按"文件存在即未导入"的
// 幂等判定完成，导入成功后归档为 `skills.json.migrated`。
pub(super) const MIGRATE_V9_TO_V10: &str = r"
DROP TABLE IF EXISTS skill_registry;
CREATE TABLE skill_registry (
    name           TEXT PRIMARY KEY,
    id             INTEGER NOT NULL DEFAULT 0,
    uuid           TEXT NOT NULL DEFAULT '',
    custom_name    TEXT NOT NULL DEFAULT '',
    description    TEXT NOT NULL DEFAULT '',
    version        TEXT NOT NULL DEFAULT '',
    enabled        INTEGER NOT NULL DEFAULT 1,
    is_builtin     INTEGER NOT NULL DEFAULT 0,
    source_path    TEXT NOT NULL DEFAULT '',
    created_at     INTEGER NOT NULL DEFAULT 0,
    updated_at     INTEGER NOT NULL DEFAULT 0,
    dir_hash       TEXT NOT NULL DEFAULT '',
    installed_at   INTEGER NOT NULL DEFAULT 0,
    last_used_at   INTEGER,
    use_count      INTEGER NOT NULL DEFAULT 0,
    uid            TEXT NOT NULL DEFAULT '',
    slug           TEXT NOT NULL DEFAULT '',
    scope_type     TEXT NOT NULL DEFAULT 'official',
    scope_id       TEXT NOT NULL DEFAULT '0',
    owner_name     TEXT NOT NULL DEFAULT '',
    category       TEXT NOT NULL DEFAULT 'general',
    tags           TEXT NOT NULL DEFAULT '',
    icon_url       TEXT NOT NULL DEFAULT '',
    latest_hash    TEXT NOT NULL DEFAULT '',
    synced_hash    TEXT NOT NULL DEFAULT '',
    pinned_hash    TEXT NOT NULL DEFAULT '',
    forked_from    TEXT NOT NULL DEFAULT '',
    fork_depth     INTEGER NOT NULL DEFAULT 0,
    visibility     TEXT NOT NULL DEFAULT 'public',
    status         TEXT NOT NULL DEFAULT 'active',
    package_url    TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL DEFAULT 'local',
    last_synced_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_registry_uuid ON skill_registry(uuid) WHERE uuid != '';
CREATE INDEX IF NOT EXISTS idx_skill_registry_uid ON skill_registry(uid) WHERE uid != '';
";

// v11：CLI 注册表 DB 化，镜像 `skill_registry` 的落库思路。`name` 为业务主键
// （所有 cli_db_* 命令按 name 定位）；manifest 派生的展示字段（display_name /
// kind / bin 等）与运行时状态（install_status / auth_status / version /
// use_count 等）分列存储，完整声明式 manifest 以 `manifest_json` 快照保留，
// 便于宿主 resolver 后续解析 installers[] / auth.candidates[] 而无需回查文件。
// 内置 manifest（`commands::cli::db::open_cli_conn` 首次打开时）幂等 seed 进表；
// 后续接 API 时以 source='api' 追加/更新。回滚口径：旧版本读新库时 SQLite
// 忽略未知表，安全；手工降级可 DROP 该表。
pub(super) const MIGRATE_V10_TO_V11: &str = r"
CREATE TABLE IF NOT EXISTS cli_registry (
    name           TEXT PRIMARY KEY,
    display_name   TEXT NOT NULL DEFAULT '',
    description    TEXT NOT NULL DEFAULT '',
    author         TEXT NOT NULL DEFAULT '',
    license        TEXT NOT NULL DEFAULT '',
    homepage       TEXT NOT NULL DEFAULT '',
    kind           TEXT NOT NULL DEFAULT 'installable',
    bin            TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL DEFAULT 'builtin',
    enabled        INTEGER NOT NULL DEFAULT 1,
    install_status TEXT NOT NULL DEFAULT 'not_installed',
    resolved_method TEXT NOT NULL DEFAULT '',
    version        TEXT NOT NULL DEFAULT '',
    bin_path       TEXT NOT NULL DEFAULT '',
    auth_method    TEXT NOT NULL DEFAULT 'none',
    auth_status    TEXT NOT NULL DEFAULT 'unknown',
    installed_at   INTEGER NOT NULL DEFAULT 0,
    created_at     INTEGER NOT NULL DEFAULT 0,
    updated_at     INTEGER NOT NULL DEFAULT 0,
    last_check_at  INTEGER,
    last_used_at   INTEGER,
    use_count      INTEGER NOT NULL DEFAULT 0,
    manifest_json  TEXT NOT NULL DEFAULT '{}'
);
";

// v12：`cli_registry` 鉴权三列。`auth_method` / `auth_status` 单字符串不足以
// 表达"是否必须鉴权 + 有哪些候选方式 + 如何判定已鉴权"，拆成结构化三列：
//   - auth_required：该 CLI 用起来是否需要先鉴权（manifest 可显式声明，
//     缺省由 seed 按 auth.method != 'none' 推导）；
//   - auth_methods_json：候选鉴权方式数组（manifest auth.candidates 快照），
//     JSON 文本，宿主/前端直接解析；
//   - auth_codes_json：鉴权状态探测判据对象（探测子命令 args + 成功/失败
//     退出码 + 成功/失败输出特征），兼容"退出码判定"（gh auth status）与
//     "输出特征判定"（aliyun configure list 之类恒零退出码）两类 CLI。
// 三列均为 manifest 派生数据，seed 每次刷新；回滚口径：旧版本忽略未知列，安全。
pub(super) const MIGRATE_V11_TO_V12: &str = r"
ALTER TABLE cli_registry ADD COLUMN auth_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cli_registry ADD COLUMN auth_methods_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE cli_registry ADD COLUMN auth_codes_json TEXT NOT NULL DEFAULT '{}';
";

// v18：CLI 产品链路下线。保留 v11/v12 历史迁移，确保旧库仍能沿完整版本链
// 升级；最终在 v17 → v18 幂等删除注册表。
pub(super) const MIGRATE_V17_TO_V18: &str = r"
DROP TABLE IF EXISTS cli_registry;
";

// v21：多项目联调组（workspace.kind='composite'）。成员清单独立成表：
//   - composite_uuid → workspace(uuid)，删组级联删成员行（不删成员项目本体）；
//   - member_uuid 引用已登记的成员 workspace（kind/os 元数据单一来源在成员行）；
//   - member_path 为成员根路径快照（scope/allowlist 解析免二次 JOIN）；
//   - member_name 是跨根别名 `成员名:/相对路径` 的左部，组内唯一；
//   - is_primary 为旧版本兼容列；新代码以 position 顺序为准。
// 回滚口径：旧版本读新库时 SQLite 忽略未知表与未知 kind 值，安全。
pub(super) const MIGRATE_V20_TO_V21: &str = r"
CREATE TABLE IF NOT EXISTS workspace_member (
    composite_uuid   TEXT NOT NULL,
    member_uuid      TEXT NOT NULL,
    member_path      TEXT NOT NULL,
    member_name      TEXT NOT NULL,
    role_description TEXT NOT NULL DEFAULT '',
    is_primary       INTEGER NOT NULL DEFAULT 0,
    position         INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (composite_uuid, member_uuid),
    FOREIGN KEY (composite_uuid) REFERENCES workspace(uuid) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_member_alias
    ON workspace_member(composite_uuid, member_name);
";

pub(super) const MIGRATE_V26_TO_V27: &str = r"
CREATE TABLE IF NOT EXISTS subagent_instance (
    parent_thread_id     TEXT NOT NULL,
    instance_id          TEXT NOT NULL,
    agent_name           TEXT NOT NULL,
    capability           TEXT NOT NULL,
    child_thread_id      TEXT NOT NULL,
    status               TEXT NOT NULL DEFAULT 'idle',
    model_key            TEXT NOT NULL DEFAULT '',
    rules_fingerprint    TEXT NOT NULL DEFAULT '',
    cache_epoch          INTEGER NOT NULL DEFAULT 1,
    structure_fingerprint TEXT NOT NULL DEFAULT '',
    routing_json         TEXT NOT NULL DEFAULT '{}',
    revision             INTEGER NOT NULL DEFAULT 0,
    active_run_id        TEXT,
    lease_until          INTEGER,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL,
    PRIMARY KEY (parent_thread_id, instance_id),
    UNIQUE (child_thread_id),
    FOREIGN KEY (parent_thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_subagent_instance_parent_updated
ON subagent_instance(parent_thread_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS subagent_checkpoint (
    parent_thread_id TEXT NOT NULL,
    instance_id      TEXT NOT NULL,
    revision         INTEGER NOT NULL,
    state_json       TEXT NOT NULL,
    updated_at       INTEGER NOT NULL,
    PRIMARY KEY (parent_thread_id, instance_id),
    FOREIGN KEY (parent_thread_id, instance_id)
      REFERENCES subagent_instance(parent_thread_id, instance_id) ON DELETE CASCADE
);
";
