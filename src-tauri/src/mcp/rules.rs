//! `mcp_approval_rule` 的读写（§10.5）。判定逻辑在 [`super::rules_eval`]。
//!
//! 规则按 `(server_id, tool_name)` 匹配，不依赖规范名文本：服务器改名、规范名因冲突改用
//! 哈希名时规则仍然有效。`pattern` 列只存创建时的规范名，供界面展示。

use super::codes::McpResult;
use super::constants_approval::{RULE_KIND_ALLOW, RULE_KIND_ASK, RULE_KIND_DENY};
use super::constants_text::{RULE_WILDCARD, TOOL_NAME_PREFIX, TOOL_NAME_SEPARATOR};
use super::rules_eval::{RuleKind, RuleSpec, RuleTarget};
use rusqlite::{params, Connection, Row};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleRow {
    pub id: String,
    pub server_id: String,
    pub project_id: Option<String>,
    pub pattern: String,
    pub tool_name: Option<String>,
    pub kind: String,
    pub paused: bool,
    pub created_at_ms: i64,
}

impl RuleRow {
    pub fn to_spec(&self) -> Option<RuleSpec> {
        let kind = RuleKind::parse(&self.kind)?;
        let target = match &self.tool_name {
            Some(tool) => RuleTarget::Tool {
                server_id: self.server_id.clone(),
                tool: tool.clone(),
            },
            None => RuleTarget::Server {
                server_id: self.server_id.clone(),
            },
        };
        Some(RuleSpec {
            target,
            kind,
            paused: self.paused,
            from_policy: false,
        })
    }
}

const SELECT: &str = "SELECT id, server_id, project_id, pattern, tool_name, kind, paused, \
     created_at_ms FROM mcp_approval_rule";

fn from_row(row: &Row<'_>) -> rusqlite::Result<RuleRow> {
    Ok(RuleRow {
        id: row.get(0)?,
        server_id: row.get(1)?,
        project_id: row.get(2)?,
        pattern: row.get(3)?,
        tool_name: row.get(4)?,
        kind: row.get(5)?,
        paused: row.get::<_, i64>(6)? != 0,
        created_at_ms: row.get(7)?,
    })
}

pub fn list(conn: &Connection) -> McpResult<Vec<RuleRow>> {
    let mut statement = conn.prepare(&format!("{SELECT} ORDER BY created_at_ms, id"))?;
    let rows = statement.query_map([], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn list_for_server(conn: &Connection, server_id: &str) -> McpResult<Vec<RuleRow>> {
    let mut statement = conn.prepare(&format!("{SELECT} WHERE server_id = ?1 ORDER BY id"))?;
    let rows = statement.query_map(params![server_id], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// 展示用规范名：`tool = None` 表示整个服务器（`mcp__<server>__*`）。
pub fn display_pattern(server_name: &str, canonical_tool: Option<&str>) -> String {
    match canonical_tool {
        Some(name) => name.to_owned(),
        None => format!("{TOOL_NAME_PREFIX}{server_name}{TOOL_NAME_SEPARATOR}{RULE_WILDCARD}"),
    }
}

pub struct NewRule<'a> {
    pub server_id: &'a str,
    pub project_id: Option<&'a str>,
    pub pattern: &'a str,
    /// 原始工具名；`None` = 整个服务器。
    pub tool_name: Option<&'a str>,
    pub kind: RuleKind,
}

/// 写入一条规则；同目标同类型已存在时不重复写，返回已有规则 id。
pub fn upsert(conn: &Connection, rule: &NewRule<'_>, now_ms: i64) -> McpResult<String> {
    let kind = rule.kind.as_str();
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM mcp_approval_rule WHERE server_id = ?1 AND kind = ?2
               AND COALESCE(tool_name, '') = COALESCE(?3, '')",
            params![rule.server_id, kind, rule.tool_name],
            |row| row.get(0),
        )
        .ok();
    if let Some(id) = existing {
        conn.execute(
            "UPDATE mcp_approval_rule SET paused = 0, pattern = ?2 WHERE id = ?1",
            params![id, rule.pattern],
        )?;
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO mcp_approval_rule (id, server_id, project_id, pattern, tool_name, kind,
             paused, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
        params![
            id,
            rule.server_id,
            rule.project_id,
            rule.pattern,
            rule.tool_name,
            kind,
            now_ms
        ],
    )?;
    Ok(id)
}

pub fn delete(conn: &Connection, id: &str) -> McpResult<bool> {
    Ok(conn.execute("DELETE FROM mcp_approval_rule WHERE id = ?1", params![id])? > 0)
}

/// 「重置全部 MCP 选择」：删掉全部规则（信任记录由调用方另行处理）。
pub fn delete_all(conn: &Connection) -> McpResult<usize> {
    Ok(conn.execute("DELETE FROM mcp_approval_rule", [])?)
}

/// 工具被删除超过保留期后连同规则清理（[`super::snapshot`] 调用）。
pub fn delete_for_tool(conn: &Connection, server_id: &str, tool: &str) -> McpResult<usize> {
    Ok(conn.execute(
        "DELETE FROM mcp_approval_rule WHERE server_id = ?1 AND tool_name = ?2",
        params![server_id, tool],
    )?)
}

impl RuleKind {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            RULE_KIND_ALLOW => Some(Self::Allow),
            RULE_KIND_ASK => Some(Self::Ask),
            RULE_KIND_DENY => Some(Self::Deny),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allow => RULE_KIND_ALLOW,
            Self::Ask => RULE_KIND_ASK,
            Self::Deny => RULE_KIND_DENY,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
        conn
    }

    #[test]
    fn upsert_is_idempotent_and_resumes() {
        let conn = conn();
        let rule = NewRule {
            server_id: "s",
            project_id: None,
            pattern: "mcp__gh__issue",
            tool_name: Some("issue"),
            kind: RuleKind::Allow,
        };
        let id = upsert(&conn, &rule, 1).unwrap();
        conn.execute("UPDATE mcp_approval_rule SET paused = 1", [])
            .unwrap();
        assert_eq!(upsert(&conn, &rule, 2).unwrap(), id);
        let rows = list(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].paused);
        let server_rule = NewRule {
            tool_name: None,
            pattern: "mcp__gh__*",
            ..rule
        };
        assert_ne!(upsert(&conn, &server_rule, 3).unwrap(), id);
        assert_eq!(list_for_server(&conn, "s").unwrap().len(), 2);
        assert_eq!(delete_for_tool(&conn, "s", "issue").unwrap(), 1);
        assert_eq!(delete_all(&conn).unwrap(), 1);
    }

    #[test]
    fn row_to_spec_targets() {
        let row = RuleRow {
            id: "r".into(),
            server_id: "s".into(),
            project_id: None,
            pattern: display_pattern("gh", None),
            tool_name: None,
            kind: RULE_KIND_ALLOW.into(),
            paused: false,
            created_at_ms: 0,
        };
        assert_eq!(row.pattern, "mcp__gh__*");
        let spec = row.to_spec().unwrap();
        assert_eq!(
            spec.target,
            RuleTarget::Server {
                server_id: "s".into()
            }
        );
        let bad = RuleRow {
            kind: "weird".into(),
            ..row
        };
        assert!(bad.to_spec().is_none());
    }
}
