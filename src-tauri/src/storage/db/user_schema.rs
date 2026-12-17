//! `user.db` schema（每用户）。

use super::constants::{
    INDEX_MEMORY_SCOPE_WORKSPACE_CREATED, TABLE_MEMORY_ENTRY, TABLE_MEMORY_IMPORT,
};
#[cfg(test)]
use super::constants::{TABLE_MEMORY_ENTRY_AUDIT, TABLE_MEMORY_ENTRY_REVISION};
#[cfg(test)]
use super::migration::open_and_migrate;
use super::migration::{open_and_migrate_timed, write_schema_version};
use super::phase_timing::PhaseTimer;
use super::user_schema_contract::verify_user_db_schema;
#[cfg(test)]
use super::user_schema_contract::USER_DB_TABLE_CONTRACTS;
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};

mod migrate;
mod sql;
mod usage_segment;
mod workspace;

use migrate::migrate_user_db;
pub use usage_segment::resolve_thread_usage_segment;
pub use workspace::{
    thread_workspace_binding, threads_in_workspace, workspace_get, workspace_list,
    workspace_rename, workspace_set_archived_at, workspace_set_kind_and_path, workspace_set_path,
    workspace_set_pinned, workspace_upsert, ThreadBinding, WorkspaceRow,
};

/// 当前 `user.db` schema 版本。定义在 `stabledge-storage-locator`（安装器据此拦截降级），
/// 新增迁移时去那里加一。
pub use stabledge_storage_locator::USER_SCHEMA_VERSION;

/// 会改写已有数据（不只是加表加列）的版本。升级经过其中任何一个时先做快照，见 [`upgrade_backup`]。
/// 以后新增这类迁移必须登记在这里。
///
/// v66（密钥变量分组）不登记：这一步只建两张空表；旧 `index.json` 的分组串按作用域懒转换，
/// 只往新表插行、源文件只读不改，原始数据原样留在 `index.json`（见 `security::secret_env::group::migrate`）。
///
/// [`upgrade_backup`]: super::upgrade_backup
pub const USER_DB_DATA_CONVERSION_VERSIONS: &[u32] = &[49, 50];

/// 运行时状态键：活动工作区 uuid（空 = 全局模式）。
pub const RUNTIME_KEY_ACTIVE_WORKSPACE_UUID: &str = "active_workspace_uuid";

/// 运行时状态键：`projects_home` 绝对路径。
pub const RUNTIME_KEY_PROJECTS_HOME: &str = "projects_home";
/// 运行时状态键：当前账号是否显式确认过 `projects_home`。
pub const RUNTIME_KEY_PROJECTS_HOME_CONFIGURED: &str = "projects_home_configured";

/// 进程内 `user.db` 迁移串行化（按库路径各一把锁，不同账号 / 测试临时库互不排队）。
/// 启动时后台恢复任务（`git_worktree::sandbox::recover`）与主线程（`UserConfig::load_strict`）
/// 会同时开库，各自读到旧版本号后都会去跑迁移链；持锁后重读版本号，后到的线程看到
/// 已是最新版本就不再迁移。同一库经不同写法的路径打开、以及跨进程的情形，由每步的
/// IMMEDIATE 事务 + `busy_timeout` 串行化并在锁内跳过已推进的步骤（见
/// `migration::migrate_step_atomically`）。
///
/// 锁顺序：本锁在前，`upgrade_backup` 的 manifest 锁在后。升级快照
/// （`upgrade_backup::snapshot`）在迁移回调里、持本锁时执行，会再拿 manifest 锁；而持
/// manifest 锁的代码（`snapshot` / `record_launch`）只做文件读写和快照副本的 backup，从不开
/// `user.db`、不拿本锁（`record_launch` 在回调返回、本锁释放之后才调用）。只有这一个方向，
/// 不会死锁；以后若要在持 manifest 锁时开库，必须先改掉这个顺序。
static USER_DB_MIGRATION_LOCKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, std::sync::Arc<std::sync::Mutex<()>>>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

fn user_db_migration_lock(db_path: &Path) -> std::sync::Arc<std::sync::Mutex<()>> {
    let mut locks = USER_DB_MIGRATION_LOCKS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    std::sync::Arc::clone(locks.entry(db_path.to_path_buf()).or_default())
}

/// 测试观测点：真正跑过迁移链的库路径（每跑一次记一条）。
#[cfg(test)]
static MIGRATION_RUNS: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

#[cfg(test)]
fn migration_runs(db_path: &Path) -> usize {
    MIGRATION_RUNS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .filter(|path| path.as_path() == db_path)
        .count()
}

/// 打开 `user_root/user.db` 并完成迁移。慢开库的 warn 带调用点（`#[track_caller]`）。
#[track_caller]
pub fn open_user_db(user_root: &Path) -> rusqlite::Result<Connection> {
    open_user_db_inner(user_root, true, std::panic::Location::caller())
}

/// 打开该用户库是否会经过数据转换版本（只读探测，读不到返回 `false`，交给正常开库处理）。
pub fn needs_data_conversion(user_root: &Path) -> bool {
    let db_path = user_root.join(super::constants::USER_DB_FILE);
    if !db_path.is_file() {
        return false;
    }
    let Ok(conn) = Connection::open_with_flags(
        &db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return false;
    };
    super::migration::read_schema_version(&conn).is_ok_and(|version| {
        super::upgrade_backup::needs_backup(
            version,
            USER_SCHEMA_VERSION,
            USER_DB_DATA_CONVERSION_VERSIONS,
        )
    })
}

/// 同 [`open_user_db`]，但升级前不做快照：只用于本身就是临时副本的库（数据找回的源快照）。
#[track_caller]
pub fn open_user_db_copy(user_root: &Path) -> rusqlite::Result<Connection> {
    open_user_db_inner(user_root, false, std::panic::Location::caller())
}

fn open_user_db_inner(
    user_root: &Path,
    keep_upgrade_backup: bool,
    site: &'static std::panic::Location<'static>,
) -> rusqlite::Result<Connection> {
    use super::constants as c;
    use super::upgrade_backup;
    let mut timer = PhaseTimer::start(c::USER_DB_OPEN_TIMING_KEY).at(site);
    let db_path = user_root.join(super::constants::USER_DB_FILE);
    let backup_dir = user_root.join(upgrade_backup::UPGRADE_BACKUPS_DIR);
    let migrated = std::cell::Cell::new(false);
    let timed = Some(&mut timer);
    let conn = open_and_migrate_timed(&db_path, USER_SCHEMA_VERSION, timed, |conn, _observed| {
        let lock = user_db_migration_lock(&db_path);
        let _serialized = lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let current = super::migration::read_schema_version(conn)?;
        if current >= USER_SCHEMA_VERSION {
            return Ok(());
        }
        migrated.set(true);
        super::user_db_wal::apply_if_fresh(conn, current);
        #[cfg(test)]
        MIGRATION_RUNS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(db_path.clone());
        if keep_upgrade_backup
            && upgrade_backup::needs_backup(
                current,
                USER_SCHEMA_VERSION,
                USER_DB_DATA_CONVERSION_VERSIONS,
            )
        {
            upgrade_backup::snapshot(
                conn,
                &backup_dir,
                super::constants::USER_DB_FILE,
                current,
                USER_SCHEMA_VERSION,
            )?;
        }
        migrate_user_db(conn, current, USER_SCHEMA_VERSION)
    })?;
    timer.lap(c::USER_DB_OPEN_PHASE_MIGRATE);
    super::user_db_wal::apply(&conn);
    timer.lap(c::USER_DB_OPEN_PHASE_WAL);
    super::terminal_history_schema::import_legacy_database(user_root, &conn)?;
    timer.lap(c::USER_DB_OPEN_PHASE_LEGACY_IMPORT);
    if migrated.get() || !super::schema_verified::is_current(&conn, &db_path)? {
        super::rule_proposal_schema::repair_approval_grant_table(&conn)?;
        // 对话索引的行号映射表：可重建的派生索引，开库幂等创建、失败不阻止开库。
        // 为降级兼容没有升 USER_SCHEMA_VERSION；以后升版本时并入正规迁移（见模块注释）。
        super::conversation_fts_key::ensure_table(&conn);
        super::thread_outbox::ensure_table(&conn);
        // 0.4.6 status 查未收到回复的跨对话消息用的索引：同上不升版本、幂等补建、失败只记日志。
        super::peer_message::ensure_from_replied_index(&conn);
        // 问题表的卡片镜像列：同上不升版本、开库幂等补齐；补不上就报错，不吞（旧版降级后忽略该列）。
        super::thread_question::mirror::ensure_card_kind_column(&conn)?;
        // 插件可选权限的「用户明确拒绝」列：同上不升版本、开库幂等补齐、补不上就报错；表不存在（手工造的
        // 部分表旧库）时跳过。必须在任何插件注册表读写之前（它们都经本函数开库），否则读写这一列的 SQL
        // 会报 no such column。
        super::plugin_permission_declined::ensure_declined_column(&conn)?;
        // 0.4.7 项目 / 对话归档列：同上不升版本（升了旧版会以 STORAGE_SCHEMA_TOO_NEW 拒开，没法回滚）、
        // 开库幂等补齐、补不上就报错；必须在任何 workspace / thread 读写之前。
        super::archive_columns::ensure_archive_columns(&conn)?;
        // 0.4.7 侧栏分组两张表：同上不升版本、开库幂等建表、建不上就报错（见 `sidebar_folder_schema`）。
        super::sidebar_folder_schema::ensure_tables(&conn)?;
        verify_user_db_schema(&conn)?;
        // v64 Skill 合集三张表的契约就近放在 `skill_bundle.rs`（主契约文件已近行数硬上限）。
        super::skill_bundle::verify_schema(&conn)?;
        // v65 对话定时、v66 密钥变量分组、v67 插件发起 Agent 审计（Q459）、v68 功力包的契约
        // 同样就近放在各自的 schema 文件。
        super::thread_schedule::verify_schema(&conn)?;
        super::secret_env_group_schema::verify_schema(&conn)?;
        super::plugin_agent_run_schema::verify_schema(&conn)?;
        super::power_pack_schema::verify_schema(&conn)?;
        super::sidebar_folder_schema::verify_schema(&conn)?;
        super::schema_verified::mark(&conn, &db_path)?;
    }
    timer.lap(c::USER_DB_OPEN_PHASE_SCHEMA);
    if keep_upgrade_backup {
        // 卡片镜像的启动清扫：本进程第一次打开这个库时作废上个进程遗留的 pending 镜像（卡都已失效）；
        // 数据找回用的临时副本不做。
        crate::thread_question::mirror_apply::sweep_on_first_open(&conn, &db_path);
        upgrade_backup::record_launch(&backup_dir);
    }
    timer.lap(c::USER_DB_OPEN_PHASE_SWEEP);
    timer.finish(c::USER_DB_OPEN_SLOW_WARN);
    Ok(conn)
}

/// 读取 `runtime_state` 字符串值。
pub fn runtime_get(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT value FROM runtime_state WHERE key = ?1")?;
    Ok(stmt
        .query_row(params![key], |row| row.get::<_, String>(0))
        .ok())
}

/// 写入 `runtime_state`。
pub fn runtime_set(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO runtime_state (key, value) VALUES (?1, ?2)",
        params![key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod upgrade_tests;

#[cfg(test)]
mod upgrade_env_group_tests;
