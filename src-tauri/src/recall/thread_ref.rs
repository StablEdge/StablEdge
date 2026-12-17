//! 不完整 thread id（短码）的解析：在调用方可见的对话里按前缀找完整 id。
//!
//! 可见口径与 `conversation` 的 search / get / send 一致：当前账号 `user.db` 里
//! `is_hidden = 0` 的对话，跨项目（含全局）都算；任务 / 子代理等隐藏线程不参与匹配，
//! 也不进候选。别的账号的对话在另一个 `user.db`，在这里根本查不到。
//!
//! 库里有与输入完全相同的 id（不论是否隐藏）时不做前缀解析，原样交给调用方的可见性
//! 校验，所以完整 id 的行为与以前一致。`thread-` 前缀之后不足 [`SHORT_ID_MIN_CHARS`]
//! 个字符时直接拒绝，不做匹配。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use crate::peer::create::THREAD_ID_PREFIX;

/// 短码命中多条可见对话：不执行，回执附候选。
pub const THREAD_ID_AMBIGUOUS: &str = "THREAD_ID_AMBIGUOUS";
/// 短码在 `thread-` 前缀之后至少要有的字符数；不够就直接要求完整 id。
pub const SHORT_ID_MIN_CHARS: usize = 8;
/// 歧义 / 找不到时回执里最多列出的候选对话数。
pub const THREAD_CANDIDATES_MAX: usize = 10;
/// 「最接近的候选」至少要与输入共享的前缀字符数（都按 `thread-` 之后计）。
pub const NEAREST_MIN_SHARED_CHARS: usize = 4;

/// 候选行的列与来源；[`candidate_from_row`] 按这个顺序取值。同名标注（`same_title`）也用它。
pub(crate) const CANDIDATE_COLUMNS: &str =
    "t.id, t.title, t.workspace_uuid, w.name, CAST(t.updated_at AS INTEGER)";
pub(crate) const CANDIDATE_FROM: &str =
    "thread t LEFT JOIN workspace w ON w.uuid = t.workspace_uuid";

/// 一条可见对话的对外标识：完整 id、标题、所属项目、最后活跃时间。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ThreadCandidate {
    pub thread_id: String,
    pub title: String,
    /// 所属项目；全局对话为 `None`。
    pub workspace_uuid: Option<String>,
    /// 项目名；全局对话或项目登记已删除时为 `None`。
    pub workspace_name: Option<String>,
    /// 最后活跃时间（`thread.updated_at`，毫秒）。
    pub updated_at: i64,
}

pub(crate) fn candidate_from_row(row: &Row<'_>) -> rusqlite::Result<ThreadCandidate> {
    let workspace_uuid: Option<String> = row.get(2)?;
    Ok(ThreadCandidate {
        thread_id: row.get(0)?,
        title: row.get(1)?,
        workspace_uuid: workspace_uuid.filter(|value| !value.is_empty()),
        workspace_name: row.get(3)?,
        updated_at: row.get::<_, Option<i64>>(4)?.unwrap_or_default(),
    })
}

/// 解析结果。`matched` 只在经前缀解析时有值（完整 id 为 `None`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolution {
    pub thread_id: String,
    pub matched: Option<ThreadCandidate>,
}

#[derive(Debug)]
pub enum ThreadRefError {
    /// 前缀不够长，没有匹配。
    TooShort,
    /// 没有命中；附最接近的可见候选（可能为空）。
    NotFound(Vec<ThreadCandidate>),
    /// 命中多条；`total` 为命中总数，`candidates` 最多 [`THREAD_CANDIDATES_MAX`] 条。
    Ambiguous {
        total: usize,
        candidates: Vec<ThreadCandidate>,
    },
    Store(rusqlite::Error),
}

impl ThreadRefError {
    /// 给模型看的说明；`raw` 是调用方传入的 id。
    pub fn message(&self, raw: &str) -> String {
        match self {
            Self::TooShort => format!(
                "thread id {raw:?} is incomplete: a complete thread id is required (an id prefix \
                 needs at least {SHORT_ID_MIN_CHARS} characters after {THREAD_ID_PREFIX:?}); copy \
                 the full id from conversation(action=\"search\")"
            ),
            Self::NotFound(nearest) if nearest.is_empty() => format!(
                "no visible conversation has thread id {raw:?} or an id starting with it; a \
                 complete thread id is required, find it with conversation(action=\"search\")"
            ),
            Self::NotFound(_) => format!(
                "no visible conversation has thread id {raw:?} or an id starting with it; a \
                 complete thread id is required. error.candidates lists the closest visible ids \
                 (at most {THREAD_CANDIDATES_MAX}), or find it with conversation(action=\"search\")"
            ),
            Self::Ambiguous { total, .. } => format!(
                "{total} visible conversations have ids starting with {raw:?}; nothing was done. \
                 Pass the complete thread id of the intended one (error.candidates lists at most \
                 {THREAD_CANDIDATES_MAX}, with project and last active time)"
            ),
            Self::Store(error) => error.to_string(),
        }
    }

    pub fn into_candidates(self) -> Vec<ThreadCandidate> {
        match self {
            Self::NotFound(candidates) | Self::Ambiguous { candidates, .. } => candidates,
            Self::TooShort | Self::Store(_) => Vec::new(),
        }
    }
}

fn significant(id: &str) -> &str {
    id.strip_prefix(THREAD_ID_PREFIX).unwrap_or(id)
}

fn row_exists(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT 1 FROM thread WHERE id = ?1", [id], |_| Ok(()))
        .optional()
        .map(|found| found.is_some())
}

/// 可见对话里 id 以 `?1` 或 `?2` 开头（`?2` 补上 `thread-` 前缀）的条件。
const PREFIX_FILTER: &str = "t.is_hidden = 0
    AND (substr(t.id, 1, length(?1)) = ?1 OR substr(t.id, 1, length(?2)) = ?2)";

/// 解析 `raw`：完整 id 原样返回；否则在可见对话里按前缀找，唯一命中才返回完整 id。
pub fn resolve(conn: &Connection, raw: &str) -> Result<Resolution, ThreadRefError> {
    let raw = raw.trim();
    if row_exists(conn, raw).map_err(ThreadRefError::Store)? {
        return Ok(Resolution {
            thread_id: raw.to_owned(),
            matched: None,
        });
    }
    let key = significant(raw);
    if key.chars().count() < SHORT_ID_MIN_CHARS {
        return Err(ThreadRefError::TooShort);
    }
    let prefixed = format!("{THREAD_ID_PREFIX}{key}");
    let total: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM thread t WHERE {PREFIX_FILTER}"),
            params![raw, prefixed],
            |row| row.get(0),
        )
        .map_err(ThreadRefError::Store)?;
    let mut candidates = prefix_candidates(conn, raw, &prefixed).map_err(ThreadRefError::Store)?;
    match total {
        0 => Err(ThreadRefError::NotFound(
            nearest(conn, key).map_err(ThreadRefError::Store)?,
        )),
        1 if candidates.len() == 1 => {
            let matched = candidates.remove(0);
            Ok(Resolution {
                thread_id: matched.thread_id.clone(),
                matched: Some(matched),
            })
        }
        _ => Err(ThreadRefError::Ambiguous {
            total: usize::try_from(total).unwrap_or(usize::MAX),
            candidates,
        }),
    }
}

fn prefix_candidates(
    conn: &Connection,
    raw: &str,
    prefixed: &str,
) -> rusqlite::Result<Vec<ThreadCandidate>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {CANDIDATE_COLUMNS} FROM {CANDIDATE_FROM}
         WHERE {PREFIX_FILTER}
         ORDER BY CAST(t.updated_at AS INTEGER) DESC
         LIMIT ?3"
    ))?;
    let rows = stmt.query_map(
        params![raw, prefixed, THREAD_CANDIDATES_MAX as i64],
        candidate_from_row,
    )?;
    rows.collect()
}

fn shared_chars(left: &str, right: &str) -> usize {
    left.chars()
        .zip(right.chars())
        .take_while(|(a, b)| a == b)
        .count()
}

/// 与 `key` 共享前缀最长的可见对话（同样长时最近活跃的在前）。只在找不到时走，扫一遍可见对话。
fn nearest(conn: &Connection, key: &str) -> rusqlite::Result<Vec<ThreadCandidate>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {CANDIDATE_COLUMNS} FROM {CANDIDATE_FROM} WHERE t.is_hidden = 0"
    ))?;
    let mut scored = Vec::new();
    for candidate in stmt.query_map([], candidate_from_row)? {
        let candidate = candidate?;
        let shared = shared_chars(significant(&candidate.thread_id), key);
        if shared >= NEAREST_MIN_SHARED_CHARS {
            scored.push((shared, candidate));
        }
    }
    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.updated_at.cmp(&a.1.updated_at))
    });
    Ok(scored
        .into_iter()
        .take(THREAD_CANDIDATES_MAX)
        .map(|(_, candidate)| candidate)
        .collect())
}

#[cfg(test)]
#[path = "thread_ref_tests.rs"]
pub(crate) mod tests;
