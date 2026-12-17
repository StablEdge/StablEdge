//! 工具定义快照（§10.4）：每次拿到目录都与 `mcp_tool_snapshot` 比对。
//!
//! - 服务器第一次有快照（刚信任后首次连接）：全部视为已确认；
//! - 新增工具：`accepted_json` 为空，默认**不可用**，直到用户启用；
//! - 定义变化：工具仍可用，但该工具的「始终允许」规则暂停，确认卡显示 diff；
//! - 删除工具：标 `removed_at_ms`，30 天后连同规则清理。
//!
//! 快照同时用于「不启动进程就能列出工具」。

use super::codes::{McpError, McpResult};
use super::constants::{MS_PER_DAY, REMOVED_TOOL_RULE_RETENTION_DAYS};
use super::types::McpToolState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[path = "snapshot_counts.rs"]
mod tool_counts;
pub use tool_counts::{counts, counts_by_server, ToolCounts};

/// 与 rmcp 无关的工具定义（宿主内部与快照共用）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolDef {
    pub name: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    pub input_schema: Value,
    #[serde(default)]
    pub output_schema: Option<Value>,
    /// 原样的 `annotations` 对象（缺省为 `{}`）。
    #[serde(default)]
    pub annotations: Value,
    #[serde(default)]
    pub meta: Option<Value>,
}

impl ToolDef {
    /// 只对会影响「工具做什么」的字段求哈希（§10.4）。
    pub fn definition_hash(&self) -> String {
        let canonical = serde_json::json!({
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "inputSchema": self.input_schema,
            "annotations": self.annotations,
        });
        let bytes =
            serde_jcs::to_vec(&canonical).unwrap_or_else(|_| canonical.to_string().into_bytes());
        super::sha256_hex(&bytes)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SnapshotRow {
    pub tool: ToolDef,
    pub accepted: Option<ToolDef>,
    pub state: McpToolState,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncOutcome {
    pub new: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
    /// 首次拉到非空目录：工具全部直接确认、不进 `new`，但设置页和 @ 列表要刷新一次，
    /// 否则刚装完的服务器在工具页一直显示「暂无工具」（用户 11-17 实机 bug）。
    pub initial: bool,
}

impl SyncOutcome {
    pub fn is_empty(&self) -> bool {
        self.new.is_empty() && self.changed.is_empty() && self.removed.is_empty()
    }
}

fn encode(tool: &ToolDef) -> McpResult<String> {
    serde_json::to_string(tool).map_err(McpError::storage)
}

fn decode(text: &str) -> Option<ToolDef> {
    serde_json::from_str(text).ok()
}

/// `auto_accept_new`：企业策略 `newToolsAutoEnabled`。
pub fn sync(
    conn: &mut Connection,
    server_id: &str,
    tools: &[ToolDef],
    auto_accept_new: bool,
    now_ms: i64,
) -> McpResult<SyncOutcome> {
    let tx = conn.transaction()?;
    let existing: i64 = tx.query_row(
        "SELECT COUNT(*) FROM mcp_tool_snapshot WHERE server_id = ?1",
        params![server_id],
        |row| row.get(0),
    )?;
    let first = existing == 0;
    let mut outcome = SyncOutcome {
        initial: first && !tools.is_empty(),
        ..SyncOutcome::default()
    };
    let mut seen = HashSet::new();
    for tool in tools {
        seen.insert(tool.name.clone());
        let json = encode(tool)?;
        let hash = tool.definition_hash();
        let prior: Option<(String, Option<String>, Option<i64>)> = tx
            .query_row(
                "SELECT current_hash, accepted_hash, removed_at_ms FROM mcp_tool_snapshot
                 WHERE server_id = ?1 AND tool_name = ?2",
                params![server_id, tool.name],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        match prior {
            None => {
                let accept = first || auto_accept_new;
                if !accept {
                    outcome.new.push(tool.name.clone());
                }
                tx.execute(
                    "INSERT INTO mcp_tool_snapshot (server_id, tool_name, current_json, current_hash,
                         accepted_json, accepted_hash, first_seen_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        server_id,
                        tool.name,
                        json,
                        hash,
                        accept.then_some(&json),
                        accept.then_some(&hash),
                        now_ms
                    ],
                )?;
            }
            Some((current_hash, accepted_hash, removed_at)) => {
                if current_hash != hash && accepted_hash.as_deref() != Some(hash.as_str()) {
                    if accepted_hash.is_some() {
                        outcome.changed.push(tool.name.clone());
                    } else {
                        outcome.new.push(tool.name.clone());
                    }
                }
                if current_hash != hash || removed_at.is_some() {
                    tx.execute(
                        "UPDATE mcp_tool_snapshot SET current_json = ?3, current_hash = ?4,
                             updated_at_ms = ?5, removed_at_ms = NULL
                         WHERE server_id = ?1 AND tool_name = ?2",
                        params![server_id, tool.name, json, hash, now_ms],
                    )?;
                }
            }
        }
    }
    let mut statement = tx.prepare(
        "SELECT tool_name FROM mcp_tool_snapshot WHERE server_id = ?1 AND removed_at_ms IS NULL",
    )?;
    let present: Vec<String> = statement
        .query_map(params![server_id], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    drop(statement);
    for name in present.into_iter().filter(|name| !seen.contains(name)) {
        tx.execute(
            "UPDATE mcp_tool_snapshot SET removed_at_ms = ?3 WHERE server_id = ?1 AND tool_name = ?2",
            params![server_id, name, now_ms],
        )?;
        outcome.removed.push(name);
    }
    purge_removed(&tx, server_id, now_ms)?;
    tx.commit()?;
    Ok(outcome)
}

fn purge_removed(conn: &Connection, server_id: &str, now_ms: i64) -> McpResult<()> {
    let cutoff = now_ms - REMOVED_TOOL_RULE_RETENTION_DAYS * MS_PER_DAY;
    let mut statement = conn.prepare(
        "SELECT tool_name FROM mcp_tool_snapshot
         WHERE server_id = ?1 AND removed_at_ms IS NOT NULL AND removed_at_ms < ?2",
    )?;
    let expired: Vec<String> = statement
        .query_map(params![server_id, cutoff], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for tool in expired {
        super::rules::delete_for_tool(conn, server_id, &tool)?;
        conn.execute(
            "DELETE FROM mcp_tool_snapshot WHERE server_id = ?1 AND tool_name = ?2",
            params![server_id, tool],
        )?;
    }
    Ok(())
}

pub fn list(conn: &Connection, server_id: &str) -> McpResult<Vec<SnapshotRow>> {
    let mut statement = conn.prepare(
        "SELECT current_json, current_hash, accepted_json, accepted_hash, removed_at_ms
         FROM mcp_tool_snapshot WHERE server_id = ?1 ORDER BY tool_name",
    )?;
    let rows = statement.query_map(params![server_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<i64>>(4)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (current, current_hash, accepted, accepted_hash, removed) = row?;
        let Some(tool) = decode(&current) else {
            continue;
        };
        let state = if removed.is_some() {
            McpToolState::Removed
        } else if accepted_hash.is_none() {
            McpToolState::New
        } else if accepted_hash.as_deref() != Some(current_hash.as_str()) {
            McpToolState::Changed
        } else {
            McpToolState::Accepted
        };
        out.push(SnapshotRow {
            tool,
            accepted: accepted.as_deref().and_then(decode),
            state,
        });
    }
    Ok(out)
}

/// 把当前定义确认为新的基线；`tools = None` 表示全部。返回确认的条数。
pub fn accept(conn: &Connection, server_id: &str, tools: Option<&[String]>) -> McpResult<usize> {
    let sql =
        "UPDATE mcp_tool_snapshot SET accepted_json = current_json, accepted_hash = current_hash
               WHERE server_id = ?1 AND removed_at_ms IS NULL
                 AND (accepted_hash IS NULL OR accepted_hash <> current_hash)";
    match tools {
        None => Ok(conn.execute(sql, params![server_id])?),
        Some(names) => {
            let mut total = 0;
            for name in names {
                total += conn.execute(
                    &format!("{sql} AND tool_name = ?2"),
                    params![server_id, name],
                )?;
            }
            Ok(total)
        }
    }
}

#[cfg(test)]
#[path = "snapshot_tests.rs"]
mod tests;
