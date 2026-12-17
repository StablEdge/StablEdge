//! 逐段行（`segment_row`）的有界扫描：`conversation get` 分页（`conversation_page.rs`）与进度段判定
//! （`final_reply_recall.rs`）共用。
//!
//! 为什么要有界（046 故障）：长对话里可见段之间可能隔着成百上千段大体积工具结果（截图、构建日志）。
//! 旧做法在 SQL 里逐行对正文跑 `json_valid` / `json_extract` 直到凑够可见段，扫描量没有上限，
//! 4 万段的线程一次 get 就超过 sidecar 的 15s 超时，客户端放弃后查询仍在宿主里跑完。现在：
//!
//! - 行长用 `octet_length` 取：SQLite 3.43+ 直接读记录头，不读溢出页。超过
//!   [`ScanBudget::row_max_bytes`] 的行不取正文（`CASE` 只在条件成立时才读该列），交给调用方当作
//!   「没有正文」的行处理；
//! - 一次扫描最多走 [`ScanBudget::rows`] 行、取 [`ScanBudget::bytes`] 字节正文，用完即停，
//!   返回最后处理完的那一行（[`ScanOutcome::stopped_after`]），调用方据此给出续翻游标。
//!
//! 排序键与游标比较也放在这里：条件只引用索引列 `(seq_no, created_at_ms, ord)`，SQLite 先在索引上
//! 判掉游标另一侧的行，不回表、不读正文。

use rusqlite::{params_from_iter, types::Value as SqlValue, Connection};

/// 一次扫描最多经过的行数（含因过大跳过的行）。
pub const SCAN_ROW_BUDGET: usize = 5_000;
/// 一次扫描最多取出的正文字节数。
pub const SCAN_BYTE_BUDGET: i64 = 32 * 1024 * 1024;
/// 单行正文超过这个字节数就不取：可见的用户 / 助手正文远小于它，超过的几乎都是工具结果。
pub const ROW_PARSE_MAX_BYTES: i64 = 1024 * 1024;

/// 行 `r` 的排序键；与 `idx_segment_row_order` 的列顺序一致。
pub const ROW_KEY: [&str; 3] = ["r.seq_no", "r.created_at_ms", "r.ord"];
pub const ORDER_FORWARD: &str = " ORDER BY r.seq_no, r.created_at_ms, r.ord";
pub const ORDER_BACKWARD: &str = " ORDER BY r.seq_no DESC, r.created_at_ms DESC, r.ord DESC";

/// `a` 排在 `b` 前面（两者可为 NULL，NULL 最小，与 `ORDER BY` 升序一致）。
fn nullable_lt(a: &str, b: &str) -> String {
    format!("({a} IS NOT {b} AND ({a} IS NULL OR ({b} IS NOT NULL AND {a} < {b})))")
}

/// 行 `lhs` 的排序键严格小于行 `rhs`；键为 `(seq_no, created_at_ms, ord)`，`ord` 非空且线程内唯一。
pub fn key_lt(lhs: [&str; 3], rhs: [&str; 3]) -> String {
    format!(
        "({seq} OR ({ls} IS {rs} AND ({created} OR ({lc} IS {rc} AND {lo} < {ro}))))",
        seq = nullable_lt(lhs[0], rhs[0]),
        created = nullable_lt(lhs[1], rhs[1]),
        ls = lhs[0],
        rs = rhs[0],
        lc = lhs[1],
        rc = rhs[1],
        lo = lhs[2],
        ro = rhs[2],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScanBudget {
    pub rows: usize,
    pub bytes: i64,
    pub row_max_bytes: i64,
}

impl ScanBudget {
    pub const DEFAULT: Self = Self {
        rows: SCAN_ROW_BUDGET,
        bytes: SCAN_BYTE_BUDGET,
        row_max_bytes: ROW_PARSE_MAX_BYTES,
    };
}

/// 扫描范围：`thread_id` 绑定为 `?1`；`condition` 以 ` AND ` 开头、只引用 `r` 的索引列，
/// 占位符从 `?2` 起与 `params` 一一对应；`order` 取 [`ORDER_FORWARD`] / [`ORDER_BACKWARD`]。
pub struct ScanQuery<'a> {
    pub thread_id: &'a str,
    pub condition: String,
    pub params: Vec<SqlValue>,
    pub order: &'static str,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScanOutcome {
    /// 预算用完而停下时，最后处理完的那一行的 `ord`；回调主动停下或扫完时为 `None`。
    pub stopped_after: Option<i64>,
}

/// 按 `query` 的顺序逐行回调 `visit(ord, content)`；`content` 为 `None` 表示该行超过单行上限、未取正文。
/// `visit` 返回 `false` 时停止（不算预算用完）。
pub fn scan_rows(
    conn: &Connection,
    query: ScanQuery<'_>,
    budget: ScanBudget,
    mut visit: impl FnMut(i64, Option<&str>) -> bool,
) -> rusqlite::Result<ScanOutcome> {
    let ScanQuery {
        thread_id,
        condition,
        mut params,
        order,
    } = query;
    let mut all_params = vec![SqlValue::Text(thread_id.to_owned())];
    all_params.append(&mut params);
    let cap = format!("?{}", all_params.len() + 1);
    all_params.push(SqlValue::Integer(budget.row_max_bytes));
    let sql = format!(
        "SELECT r.ord, octet_length(r.content_json),
                CASE WHEN octet_length(r.content_json) <= {cap} THEN r.content_json END
         FROM segment_row r
         WHERE r.thread_id = ?1{condition}{order}"
    );
    let mut statement = conn.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(all_params))?;
    let mut visited = 0_usize;
    let mut bytes = 0_i64;
    let mut last_done: Option<i64> = None;
    while let Some(row) = rows.next()? {
        let ord: i64 = row.get(0)?;
        let length: Option<i64> = row.get(1)?;
        let length = length.unwrap_or_default();
        let parsed = length <= budget.row_max_bytes;
        // 第一行总要处理，预算用完时才一定有 `stopped_after`，续翻游标不会原地打转。
        let over_bytes = parsed && visited > 0 && bytes.saturating_add(length) > budget.bytes;
        if visited >= budget.rows.max(1) || over_bytes {
            return Ok(ScanOutcome {
                stopped_after: last_done,
            });
        }
        visited += 1;
        let content: Option<String> = if parsed { row.get(2)? } else { None };
        if parsed {
            bytes = bytes.saturating_add(length);
        }
        if !visit(ord, content.as_deref()) {
            return Ok(ScanOutcome::default());
        }
        last_done = Some(ord);
    }
    Ok(ScanOutcome::default())
}

#[cfg(test)]
#[path = "row_scan_tests.rs"]
mod tests;
