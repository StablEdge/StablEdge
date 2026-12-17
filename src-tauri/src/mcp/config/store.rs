//! `mcp_server` 表的读写。配置主体以 JSON 存 `config_json`（字段多、随期次增长），
//! 需要索引 / 唯一约束的列（name、scope、project_id、transport、enabled）单独成列。

use super::super::codes::{McpError, McpResult};
use super::super::types::{McpServerDraft, McpServerInfo, McpServerRecord};
use rusqlite::{params, Connection, OptionalExtension, Row};

const SELECT: &str = "SELECT id, enabled, source, config_json, launch_fingerprint, protocol_hint, \
     server_info_json, created_at_ms, updated_at_ms FROM mcp_server";

fn from_row(row: &Row<'_>) -> rusqlite::Result<(McpServerRecord, String)> {
    let config: String = row.get(3)?;
    let info: Option<String> = row.get(6)?;
    let record = McpServerRecord {
        id: row.get(0)?,
        enabled: row.get::<_, i64>(1)? != 0,
        source: row.get(2)?,
        draft: McpServerDraft::named("placeholder"),
        launch_fingerprint: row.get(4)?,
        protocol_hint: row.get(5)?,
        server_info: info.and_then(|text| serde_json::from_str::<McpServerInfo>(&text).ok()),
        created_at_ms: row.get(7)?,
        updated_at_ms: row.get(8)?,
    };
    Ok((record, config))
}

fn decode((mut record, config): (McpServerRecord, String)) -> McpResult<McpServerRecord> {
    record.draft = serde_json::from_str(&config)
        .map_err(|e| McpError::storage(format!("mcp_server {} config: {e}", record.id)))?;
    Ok(record)
}

pub fn list(conn: &Connection) -> McpResult<Vec<McpServerRecord>> {
    let mut statement = conn.prepare(&format!("{SELECT} ORDER BY name, id"))?;
    let rows = statement.query_map([], from_row)?;
    rows.map(|row| decode(row?)).collect()
}

pub fn get(conn: &Connection, id: &str) -> McpResult<Option<McpServerRecord>> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), params![id], from_row)
        .optional()?
        .map(decode)
        .transpose()
}

pub fn require(conn: &Connection, id: &str) -> McpResult<McpServerRecord> {
    get(conn, id)?.ok_or_else(|| McpError::not_found(id))
}

/// 同作用域下的重名检查（UNIQUE 索引兜底，这里给出可读错误）。
pub fn name_taken(
    conn: &Connection,
    draft: &McpServerDraft,
    except_id: Option<&str>,
) -> McpResult<bool> {
    let found: Option<String> = conn
        .query_row(
            "SELECT id FROM mcp_server WHERE scope = ?1 AND COALESCE(project_id, '') = ?2 \
             AND name = ?3",
            params![
                draft.scope,
                draft.project_id.clone().unwrap_or_default(),
                draft.name
            ],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some_and(|id| Some(id.as_str()) != except_id))
}

pub fn insert(conn: &Connection, record: &McpServerRecord) -> McpResult<()> {
    let config = serde_json::to_string(&record.draft).map_err(McpError::storage)?;
    let info = record
        .server_info
        .as_ref()
        .and_then(|info| serde_json::to_string(info).ok());
    conn.execute(
        "INSERT INTO mcp_server (id, name, scope, project_id, transport, enabled, source,
             config_json, launch_fingerprint, protocol_hint, server_info_json,
             created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            record.id,
            record.draft.name,
            record.draft.scope,
            record.draft.project_id,
            record.draft.transport,
            i64::from(record.enabled),
            record.source,
            config,
            record.launch_fingerprint,
            record.protocol_hint,
            info,
            record.created_at_ms,
            record.updated_at_ms,
        ],
    )?;
    Ok(())
}

pub fn update_config(
    conn: &Connection,
    id: &str,
    draft: &McpServerDraft,
    fingerprint: Option<&str>,
    now_ms: i64,
) -> McpResult<()> {
    let config = serde_json::to_string(draft).map_err(McpError::storage)?;
    let changed = conn.execute(
        "UPDATE mcp_server SET name = ?2, scope = ?3, project_id = ?4, transport = ?5,
             config_json = ?6, launch_fingerprint = ?7, updated_at_ms = ?8 WHERE id = ?1",
        params![
            id,
            draft.name,
            draft.scope,
            draft.project_id,
            draft.transport,
            config,
            fingerprint,
            now_ms
        ],
    )?;
    if changed == 0 {
        return Err(McpError::not_found(id));
    }
    Ok(())
}

pub fn set_enabled(conn: &Connection, id: &str, enabled: bool, now_ms: i64) -> McpResult<()> {
    let changed = conn.execute(
        "UPDATE mcp_server SET enabled = ?2, updated_at_ms = ?3 WHERE id = ?1",
        params![id, i64::from(enabled), now_ms],
    )?;
    if changed == 0 {
        return Err(McpError::not_found(id));
    }
    Ok(())
}

pub fn set_connection_info(
    conn: &Connection,
    id: &str,
    protocol_hint: Option<&str>,
    info: &McpServerInfo,
) -> McpResult<()> {
    let info = serde_json::to_string(info).map_err(McpError::storage)?;
    conn.execute(
        "UPDATE mcp_server SET protocol_hint = ?2, server_info_json = ?3 WHERE id = ?1",
        params![id, protocol_hint, info],
    )?;
    Ok(())
}

/// 删服务器连同信任、快照、规则（审计保留到过期清理）。
pub fn delete(conn: &mut Connection, id: &str) -> McpResult<bool> {
    let tx = conn.transaction()?;
    let removed = tx.execute("DELETE FROM mcp_server WHERE id = ?1", params![id])?;
    for table in ["mcp_trust", "mcp_tool_snapshot", "mcp_approval_rule"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE server_id = ?1"),
            params![id],
        )?;
    }
    tx.commit()?;
    Ok(removed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
        conn
    }

    fn record(id: &str, name: &str) -> McpServerRecord {
        let mut draft = McpServerDraft::named(name);
        draft.command = Some("npx".into());
        McpServerRecord {
            id: id.into(),
            draft,
            enabled: false,
            source: "manual".into(),
            launch_fingerprint: Some("fp".into()),
            protocol_hint: None,
            server_info: None,
            created_at_ms: 1,
            updated_at_ms: 1,
        }
    }

    #[test]
    fn crud_roundtrip() {
        let mut conn = conn();
        insert(&conn, &record("a", "alpha")).unwrap();
        let mut loaded = require(&conn, "a").unwrap();
        assert_eq!(loaded.draft.name, "alpha");
        assert!(name_taken(&conn, &loaded.draft, None).unwrap());
        assert!(!name_taken(&conn, &loaded.draft, Some("a")).unwrap());
        loaded.draft.args = vec!["x".into()];
        update_config(&conn, "a", &loaded.draft, Some("fp2"), 2).unwrap();
        set_enabled(&conn, "a", true, 3).unwrap();
        let again = require(&conn, "a").unwrap();
        assert!(again.enabled);
        assert_eq!(again.draft.args, vec!["x"]);
        assert_eq!(again.launch_fingerprint.as_deref(), Some("fp2"));
        assert!(delete(&mut conn, "a").unwrap());
        assert!(get(&conn, "a").unwrap().is_none());
        assert_eq!(
            set_enabled(&conn, "a", true, 4).unwrap_err().code,
            super::super::super::codes::LOCAL_MCP_SERVER_NOT_FOUND
        );
    }
}
