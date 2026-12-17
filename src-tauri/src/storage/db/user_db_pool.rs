//! `user.db` 连接复用：热路径借一条已开好的连接执行闭包，用完放回。
//!
//! 为什么要有：每次 [`open_user_db`] 都要读版本号、确认 WAL、查 legacy 导入、比对契约校验
//! 标记；11-28 冲高期间每分钟有 105～299 次开库超过 300ms（慢在 `open_migrate`），是宿主 CPU
//! 阵发的放大因素。热读路径（插件注册表、事件通道对账、Skill 停用名单、对话定时 tick）改走
//! [`with_user_db`]，其余调用点照旧逐次开库。
//!
//! 约定：
//! - 池里的连接都由 [`open_user_db`] 开出，busy_timeout、WAL、同步级别与逐次开库完全一致；
//!   首次开库的迁移、修补与清扫照旧只在新开时跑。
//! - 契约校验（`schema_verified`）只在开库时查一次，复用的连接不再查。前提是只有宿主进程改
//!   user.db 的结构。11-28 核对结论：sidecar（`python/`）对 user.db 只有一处只读 SELECT
//!   （`usage_log._persisted_thread_segment`），它建表、改表的都是自己的独立库（`llm_usage.db`、
//!   `llm_audit.db`、`harness_state.db`）；`plugin_worker/`、`global_worker/` 是宿主进程内的模块，
//!   同样经 `open_user_db` 开库；`office-worker/`、`plugin/`、`tui/` 不碰 user.db；安装器的快照
//!   恢复只在宿主退出后运行。宿主内其他模块运行期的 `CREATE TABLE IF NOT EXISTS` 由 SQLite
//!   让其余连接自动重新编译语句，复用的连接照常可用。
//! - 闭包里不得改连接级状态：写 PRAGMA、ATTACH、建 TEMP 表、注册自定义函数都会串给下一个
//!   借用者。要做这些的调用方继续用 `open_user_db` 独立开库。
//! - 只有闭包返回 Ok、连接回到自动提交（没有未结束的事务）、且借出后没有被 evict 过，连接才
//!   放回；闭包出错或 panic 时连接直接关掉，不把半截状态留给下一个借用者。
//! - 替换、搬迁、删除 user.db 或整个 user_root 之前必须调 [`evict`] / [`evict_all`]：Windows 上
//!   文件开着就删不掉、改不了名。evict 只能立刻关掉空闲连接；正在闭包里用的连接要等闭包结束，
//!   归还时发现代次变了就关掉，不会再放回池里。
//! - evict 的路径必须和借用时传入的 `user_root` 写法一致：池的键是 `user_root.join(USER_DB_FILE)`，
//!   evict 按 `Path::starts_with` 逐段比对，不做规范化。`\\?\` 前缀与普通盘符、盘符或目录大小写
//!   不同、联接或 8.3 短名，都会被当成另一个库而漏关。两边都从宿主下发的同一个 user_root 取路径，
//!   不要自己拼或 canonicalize。
//! - 锁只包住「取出空闲连接」和「放回连接」（取出时顺带摘下各库过期的空闲连接、库数超限时腾掉
//!   最久没借的库，摘下的连接都在锁外关），开库和执行闭包都在锁外，闭包里可以再借（嵌套借用
//!   拿到的是另一条连接）。

use super::constants::{
    USER_DB_FILE, USER_DB_POOL_ENABLED, USER_DB_POOL_IDLE_TTL, USER_DB_POOL_MAX_IDLE,
    USER_DB_POOL_MAX_ROOTS,
};
use super::user_schema::open_user_db;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

struct Idle {
    conn: Connection,
    returned_at: Instant,
}

/// 一个库的空闲连接与代次。代次在条目建立时从全局发号器取：evict 移除条目后再重建，
/// 新代次也不会撞上借出在外的旧值。
struct DbPool {
    generation: u64,
    idle: Vec<Idle>,
    last_checkout: Instant,
}

/// 各库条目，键为 `user_root/user.db`。生产只用全局 [`POOL`]；单测各自建一个，并行跑的其他
/// 测试（插件、Skill 等也走全局池）腾条目、evict 时就不会干扰池自己的断言。
#[derive(Default)]
struct Pool(Mutex<HashMap<PathBuf, DbPool>>);

static POOL: LazyLock<Pool> = LazyLock::new(Pool::default);
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

/// 测试观测点：经池真正新开的库路径（每开一次记一条）。
#[cfg(test)]
static OPENS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// 池参数；生产只用 [`CONFIG`]，测试注入短 TTL 或关掉复用。
#[derive(Clone, Copy)]
struct PoolConfig {
    enabled: bool,
    max_idle: usize,
    max_roots: usize,
    idle_ttl: Duration,
}

const CONFIG: PoolConfig = PoolConfig {
    enabled: USER_DB_POOL_ENABLED,
    max_idle: USER_DB_POOL_MAX_IDLE,
    max_roots: USER_DB_POOL_MAX_ROOTS,
    idle_ttl: USER_DB_POOL_IDLE_TTL,
};

/// 借一条 `user_root/user.db` 的连接执行 `f`；池里没有空闲连接就经 [`open_user_db`] 新开。
/// 借到新开的连接时，慢开库的 warn 记的是本函数的调用点（整条链都带 `#[track_caller]`）。
#[track_caller]
pub fn with_user_db<T>(
    user_root: &Path,
    f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    run(&POOL, &CONFIG, user_root, f, std::convert::identity)
}

/// 同 [`with_user_db`]，闭包返回调用方自己的错误类型（`String`、领域错误）；开库失败经
/// `from_sqlite` 转成该类型，调用方原来的错误文本因此不变。
#[track_caller]
pub fn with_user_db_as<T, E>(
    user_root: &Path,
    f: impl FnOnce(&mut Connection) -> Result<T, E>,
    from_sqlite: impl FnOnce(rusqlite::Error) -> E,
) -> Result<T, E> {
    run(&POOL, &CONFIG, user_root, f, from_sqlite)
}

#[path = "user_db_pool_lease.rs"]
mod lease;
pub use lease::{checkout, with_optional_user_db, PooledUserDb};

/// 关掉 `path` 这个 user_root 的空闲连接，以及 `path` 之下所有 user_root 的（搬整个数据目录时
/// 传上层目录即可）；借出在外的连接归还时丢弃。空路径什么都不做，免得误清全部。
pub fn evict(path: &Path) {
    POOL.evict(path);
}

/// 关掉全部空闲连接；借出在外的连接归还时丢弃。
pub fn evict_all() {
    let removed = std::mem::take(&mut *POOL.lock());
    drop(removed);
}

impl Pool {
    fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, DbPool>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn evict(&self, path: &Path) {
        if path.as_os_str().is_empty() {
            return;
        }
        let mut removed = Vec::new();
        self.lock().retain(|key, entry| {
            let hit = key.starts_with(path);
            if hit {
                removed.push(std::mem::take(&mut entry.idle));
            }
            !hit
        });
        // 关连接会落 WAL checkpoint，放在锁外做。
        drop(removed);
    }
}

#[track_caller]
fn run<T, E>(
    pool: &Pool,
    config: &PoolConfig,
    user_root: &Path,
    f: impl FnOnce(&mut Connection) -> Result<T, E>,
    from_sqlite: impl FnOnce(rusqlite::Error) -> E,
) -> Result<T, E> {
    if !config.enabled {
        let mut conn = open_counted(user_root).map_err(from_sqlite)?;
        return f(&mut conn);
    }
    let mut lease = Lease::checkout(pool, config, user_root).map_err(from_sqlite)?;
    let result = f(&mut lease.conn);
    if result.is_ok() {
        lease.release(pool, config);
    }
    result
}

/// 借出的连接。只有 [`Lease::release`] 会把它放回池里；闭包出错、panic 展开时它随 Lease
/// 一起 drop，连接关闭。
struct Lease {
    key: PathBuf,
    generation: u64,
    conn: Connection,
}

impl Lease {
    #[track_caller]
    fn checkout(pool: &Pool, config: &PoolConfig, user_root: &Path) -> rusqlite::Result<Self> {
        let key = user_root.join(USER_DB_FILE);
        let now = Instant::now();
        let (generation, reused, closing) = {
            let mut entries = pool.lock();
            let mut closing: Vec<Idle> = entries
                .values_mut()
                .flat_map(|entry| take_expired(&mut entry.idle, now, config.idle_ttl))
                .collect();
            if !entries.contains_key(&key) {
                closing.extend(make_room(&mut entries, config.max_roots));
            }
            let entry = entries.entry(key.clone()).or_insert_with(|| DbPool {
                generation: NEXT_GENERATION.fetch_add(1, Ordering::Relaxed),
                idle: Vec::new(),
                last_checkout: now,
            });
            entry.last_checkout = now;
            (entry.generation, entry.idle.pop(), closing)
        };
        drop(closing);
        let conn = match reused {
            Some(idle) => idle.conn,
            None => open_counted(user_root)?,
        };
        Ok(Self {
            key,
            generation,
            conn,
        })
    }

    fn release(self, pool: &Pool, config: &PoolConfig) {
        let Self {
            key,
            generation,
            conn,
        } = self;
        if !conn.is_autocommit() {
            return;
        }
        let now = Instant::now();
        // 锁守卫是这条 let 语句的临时值，语句结束即解锁；关连接在锁外。
        let (rejected, expired) = match pool.lock().get_mut(&key) {
            Some(entry) if entry.generation == generation => {
                let expired = take_expired(&mut entry.idle, now, config.idle_ttl);
                if entry.idle.len() < config.max_idle {
                    entry.idle.push(Idle {
                        conn,
                        returned_at: now,
                    });
                    (None, expired)
                } else {
                    (Some(conn), expired)
                }
            }
            _ => (Some(conn), Vec::new()),
        };
        drop((rejected, expired));
    }
}

/// 库的条目数到上限时移除最久没借过的那个，空闲连接交给调用方在锁外关闭；它借出在外的连接
/// 归还时找不到同代次条目，直接关掉。
fn make_room(entries: &mut HashMap<PathBuf, DbPool>, max_roots: usize) -> Vec<Idle> {
    if entries.len() < max_roots {
        return Vec::new();
    }
    let oldest = entries
        .iter()
        .min_by_key(|(_, entry)| entry.last_checkout)
        .map(|(key, _)| key.clone());
    oldest
        .and_then(|key| entries.remove(&key))
        .map(|entry| entry.idle)
        .unwrap_or_default()
}

/// 取出空闲超过 `ttl` 的连接交给调用方在锁外关闭；`now` 由调用方给，测试可以拨钟。
fn take_expired(idle: &mut Vec<Idle>, now: Instant, ttl: Duration) -> Vec<Idle> {
    let (expired, fresh): (Vec<Idle>, Vec<Idle>) = std::mem::take(idle)
        .into_iter()
        .partition(|entry| now.saturating_duration_since(entry.returned_at) >= ttl);
    *idle = fresh;
    expired
}

#[track_caller]
fn open_counted(user_root: &Path) -> rusqlite::Result<Connection> {
    let conn = open_user_db(user_root)?;
    #[cfg(test)]
    OPENS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .push(user_root.to_path_buf());
    Ok(conn)
}

#[cfg(test)]
#[path = "user_db_pool_tests.rs"]
mod tests;
