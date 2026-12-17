//! 设置页摘要只要工具计数：在 SQL 里按哈希列聚合，不再为了数个数把每个工具的
//! `current_json` / `accepted_json` 全量反序列化（工具多、schema 大的服务器上这是列表页的大头）。
//!
//! 口径与 [`super::list`] 逐条解码后的状态完全一致：
//! - 已删除（`removed_at_ms` 非空）不计入任何一项；
//! - 新增 = 未删除且 `accepted_hash` 为空；
//! - 变更 = 未删除、`accepted_hash` 非空且与 `current_hash` 不同；
//! - `list` 会跳过 `current_json` 解不出 [`super::ToolDef`] 的行，这里用 JSON 函数按同样的
//!   必填与类型约束排除（见 [`DECODABLE`]）。`encode` 只写对象，serde 另外能接受的数组写法和
//!   重复键不会出现在库里，不在此复刻。

use super::super::codes::McpResult;
use rusqlite::{params, Connection};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ToolCounts {
    /// 未删除的工具数。
    pub total: u32,
    pub new: u32,
    pub changed: u32,
}

/// `current_json` 能否解码成 `ToolDef`：顶层是对象、`name` 是字符串、`input_schema` 存在（值不限），
/// `title` / `description` 缺省或为字符串 / null；其余字段 serde 都接受任意值。
/// 用 CASE 包住：无效 JSON 进 `json_type` 会直接报错，CASE 保证先判 `json_valid`。
const DECODABLE: &str = "CASE WHEN json_valid(current_json) THEN
        json_type(current_json) = 'object'
        AND json_type(current_json, '$.name') = 'text'
        AND json_type(current_json, '$.input_schema') IS NOT NULL
        AND COALESCE(json_type(current_json, '$.title'), 'null') IN ('text', 'null')
        AND COALESCE(json_type(current_json, '$.description'), 'null') IN ('text', 'null')
    ELSE 0 END";

/// 只看单个服务器时的过滤条件（走主键前缀）；全表时不加条件。
const FILTER_ONE_SERVER: &str = "server_id = ?1 AND";

fn select_sql(filter: &str) -> String {
    format!(
        "SELECT server_id,
                COUNT(CASE WHEN removed_at_ms IS NULL THEN 1 END),
                COUNT(CASE WHEN removed_at_ms IS NULL AND accepted_hash IS NULL THEN 1 END),
                COUNT(CASE WHEN removed_at_ms IS NULL AND accepted_hash IS NOT NULL
                                AND accepted_hash <> current_hash THEN 1 END)
         FROM mcp_tool_snapshot WHERE {filter} ({DECODABLE}) GROUP BY server_id"
    )
}

fn saturate(n: i64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn read(
    conn: &Connection,
    sql: &str,
    args: impl rusqlite::Params,
) -> McpResult<HashMap<String, ToolCounts>> {
    let mut statement = conn.prepare(sql)?;
    let rows = statement.query_map(args, |row| {
        Ok((
            row.get::<_, String>(0)?,
            ToolCounts {
                total: saturate(row.get(1)?),
                new: saturate(row.get(2)?),
                changed: saturate(row.get(3)?),
            },
        ))
    })?;
    let counts: HashMap<String, ToolCounts> = rows.collect::<Result<_, _>>()?;
    Ok(counts)
}

/// 单个服务器的工具计数；没有快照时全为 0。
pub fn counts(conn: &Connection, server_id: &str) -> McpResult<ToolCounts> {
    let mut all = read(conn, &select_sql(FILTER_ONE_SERVER), params![server_id])?;
    Ok(all.remove(server_id).unwrap_or_default())
}

/// 一次查询拿到全部服务器的计数（设置页列表用）；没有快照的服务器不在表里，按 0 处理。
pub fn counts_by_server(conn: &Connection) -> McpResult<HashMap<String, ToolCounts>> {
    read(conn, &select_sql(""), params![])
}
