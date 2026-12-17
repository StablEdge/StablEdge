//! 对话索引 `conversation_visible_fts` 的行号映射表 `conversation_visible_fts_key`。
//!
//! FTS 表的 `thread_id` / `segment_id` 是 UNINDEXED 列，按它们删除要整表扫。映射表记下每个
//! FTS 行的 rowid 属于哪个线程的哪一段，删除时先查映射再按 rowid 删（见 `recall::fts_key`）。
//!
//! 这是可随时重建的派生索引：不进 schema 契约，开库时幂等创建，内容由后台校验从 FTS 回填。
//! 为了降级兼容不升 `USER_SCHEMA_VERSION`（旧版本开到带这张表的库照常工作，只是不维护它，
//! 下次新版本启动会校验出不一致并重建）。以后升 schema 版本时应并入正规迁移。
//!
//! 主键用 FTS rowid 而不是 (thread_id, segment_id)：旧数据里同一线程可能有重复段 id。

use rusqlite::Connection;

/// 映射表名。
pub const TABLE_CONVERSATION_FTS_KEY: &str = "conversation_visible_fts_key";

/// `runtime_state` 键：最近一次校验通过时写入的令牌。进程内记住的令牌与库里的不一致
/// （库文件被替换）时不信任映射，回到整表扫并重新校验。
pub const RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN: &str = "conversation_visible_fts_key_token";

const CREATE_CONVERSATION_FTS_KEY: &str = "
CREATE TABLE IF NOT EXISTS conversation_visible_fts_key (
    fts_rowid INTEGER PRIMARY KEY,
    thread_id TEXT NOT NULL,
    segment_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversation_visible_fts_key_segment
    ON conversation_visible_fts_key(thread_id, segment_id);
";

// ---- FTS 写入 ----

pub const SQL_FTS_INSERT: &str = "INSERT INTO conversation_visible_fts (
        thread_id, segment_id, workspace_uuid, role, content
     ) VALUES (?1, ?2, ?3, ?4, ?5)";
/// 整表扫：映射不可用时的老路径。
pub const SQL_FTS_SCAN_DELETE_THREAD: &str =
    "DELETE FROM conversation_visible_fts WHERE thread_id = ?1";
/// 整表扫：映射不可用时的老路径。`?2` 是段 id 的 JSON 数组。
pub const SQL_FTS_SCAN_DELETE_SEGMENTS: &str = "DELETE FROM conversation_visible_fts
     WHERE thread_id = ?1 AND segment_id IN (SELECT value FROM json_each(?2))";
/// 按 rowid 删除；同时核对线程与段 id，映射指错行时影响 0 行，绝不误删别的行。
pub const SQL_FTS_DELETE_BY_ROWID: &str = "DELETE FROM conversation_visible_fts
     WHERE rowid = ?1 AND thread_id = ?2 AND segment_id = ?3";

// ---- 映射维护 ----

pub const SQL_KEY_UPSERT: &str = "INSERT OR REPLACE INTO conversation_visible_fts_key
     (fts_rowid, thread_id, segment_id) VALUES (?1, ?2, ?3)";
pub const SQL_KEY_SELECT_THREAD: &str = "SELECT fts_rowid, segment_id
     FROM conversation_visible_fts_key WHERE thread_id = ?1";
pub const SQL_KEY_SELECT_SEGMENTS: &str = "SELECT fts_rowid, segment_id
     FROM conversation_visible_fts_key
     WHERE thread_id = ?1 AND segment_id IN (SELECT value FROM json_each(?2))";
pub const SQL_KEY_DELETE_THREAD: &str =
    "DELETE FROM conversation_visible_fts_key WHERE thread_id = ?1";
pub const SQL_KEY_DELETE_SEGMENTS: &str = "DELETE FROM conversation_visible_fts_key
     WHERE thread_id = ?1 AND segment_id IN (SELECT value FROM json_each(?2))";

// ---- 校验与回填（按 rowid 区间 `(?1, ?2]` 分批）----
//
// 优先读 FTS5 的内容影子表：`thread_id` / `segment_id` 是前两列，只读它们不会把长正文的
// 溢出页读进来。影子表名属于 FTS5 内部格式，读不到时退回虚表本身。只收两列都是文本的行
// （按 rowid 删除时的核对条件同样只会命中文本值）。

pub const SQL_SOURCE_PAGE_SHADOW: &str = "SELECT id, c0, c1 FROM conversation_visible_fts_content
     WHERE id > ?1 AND typeof(c0) = 'text' AND typeof(c1) = 'text'
     ORDER BY id LIMIT ?2";
pub const SQL_SOURCE_PAGE_VTAB: &str = "SELECT rowid, thread_id, segment_id
     FROM conversation_visible_fts
     WHERE rowid > ?1 AND typeof(thread_id) = 'text' AND typeof(segment_id) = 'text'
     ORDER BY rowid LIMIT ?2";
pub const SQL_KEY_RANGE: &str = "SELECT fts_rowid, thread_id, segment_id
     FROM conversation_visible_fts_key
     WHERE fts_rowid > ?1 AND fts_rowid <= ?2 ORDER BY fts_rowid";
pub const SQL_KEY_DELETE_RANGE: &str =
    "DELETE FROM conversation_visible_fts_key WHERE fts_rowid > ?1 AND fts_rowid <= ?2";
pub const SQL_KEY_REFILL_RANGE_SHADOW: &str = "INSERT INTO conversation_visible_fts_key
     (fts_rowid, thread_id, segment_id)
     SELECT id, c0, c1 FROM conversation_visible_fts_content
     WHERE id > ?1 AND id <= ?2 AND typeof(c0) = 'text' AND typeof(c1) = 'text'";
pub const SQL_KEY_REFILL_RANGE_VTAB: &str = "INSERT INTO conversation_visible_fts_key
     (fts_rowid, thread_id, segment_id)
     SELECT rowid, thread_id, segment_id FROM conversation_visible_fts
     WHERE rowid > ?1 AND rowid <= ?2
       AND typeof(thread_id) = 'text' AND typeof(segment_id) = 'text'";

/// 建映射表（幂等）。失败只记 warn、不阻止开库：映射不可用时所有写入退回整表扫。
pub fn ensure_table(conn: &Connection) {
    if let Err(error) = try_ensure_table(conn) {
        tracing::warn!(
            table = TABLE_CONVERSATION_FTS_KEY,
            error = %error,
            "conversation fts key table unavailable; falling back to full scans"
        );
    }
}

/// 同 [`ensure_table`]，但把错误交给调用方（后台校验用）。
pub fn try_ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(CREATE_CONVERSATION_FTS_KEY)
}
