//! 设置页只读视图之二（§13.1）：工具列表（含审批状态）与审批规则列表。

use super::codes::McpResult;
use super::config::{store, tool_allowed_by_config};
use super::constants_approval::{
    TOOL_APPROVAL_ALWAYS, TOOL_APPROVAL_ASK, TOOL_APPROVAL_BLOCKED, TOOL_APPROVAL_PAUSED,
};
use super::naming::canonical_tool_map;
use super::policy::{self, McpPolicy};
use super::rules::{self, RuleRow};
use super::rules_eval::RuleKind;
use super::snapshot;
use super::types::{McpRuleView, McpToolState, McpToolView};
use rusqlite::Connection;
use std::collections::HashMap;

/// 服务器级 allow（`tool_name = None`）覆盖该服务器全部工具，与判定同一条（`rules_eval` 硬规则 1）。
fn approval_state(
    rules: &[RuleRow],
    policy: &McpPolicy,
    canonical: &str,
    server: &str,
    tool: &str,
) -> &'static str {
    if policy.tool_rule(canonical, server) == Some(RuleKind::Deny)
        || rules.iter().any(|r| {
            r.kind == RuleKind::Deny.as_str() && r.tool_name.as_deref().is_none_or(|t| t == tool)
        })
    {
        return TOOL_APPROVAL_BLOCKED;
    }
    let allows: Vec<&RuleRow> = rules
        .iter()
        .filter(|r| {
            r.kind == RuleKind::Allow.as_str() && r.tool_name.as_deref().is_none_or(|t| t == tool)
        })
        .collect();
    match (allows.iter().any(|r| !r.paused), allows.is_empty()) {
        (true, _) => TOOL_APPROVAL_ALWAYS,
        (false, false) => TOOL_APPROVAL_PAUSED,
        _ => TOOL_APPROVAL_ASK,
    }
}

pub(super) fn tool_views(conn: &Connection, server_id: &str) -> McpResult<Vec<McpToolView>> {
    let record = store::require(conn, server_id)?;
    let policy = policy::load(conn)?;
    let rules = rules::list_for_server(conn, server_id)?;
    let rows = snapshot::list(conn, server_id)?;
    let names: Vec<String> = rows.iter().map(|row| row.tool.name.clone()).collect();
    let reverse: HashMap<String, String> = canonical_tool_map(&record.draft.name, &names)
        .into_iter()
        .map(|(canonical, original)| (original, canonical))
        .collect();
    let to_json = |def: &snapshot::ToolDef| serde_json::to_value(def).unwrap_or_default();
    Ok(rows
        .into_iter()
        .map(|row| {
            let canonical = reverse.get(&row.tool.name).cloned().unwrap_or_default();
            McpToolView {
                approval_state: approval_state(
                    &rules,
                    &policy,
                    &canonical,
                    &record.draft.name,
                    &row.tool.name,
                )
                .to_owned(),
                enabled: tool_allowed_by_config(&record.draft, &row.tool.name),
                previous: (row.state == McpToolState::Changed)
                    .then(|| row.accepted.as_ref().map(to_json))
                    .flatten(),
                current: to_json(&row.tool),
                name: row.tool.name.clone(),
                canonical_name: canonical,
                title: row.tool.title.clone(),
                description: row.tool.description.clone(),
                annotations: row.tool.annotations.clone(),
                state: row.state,
            }
        })
        .collect())
}

pub(super) fn rule_views(conn: &Connection) -> McpResult<Vec<McpRuleView>> {
    let names: HashMap<String, String> = store::list(conn)?
        .into_iter()
        .map(|record| (record.id, record.draft.name))
        .collect();
    Ok(rules::list(conn)?
        .into_iter()
        .map(|row| McpRuleView {
            server_name: names.get(&row.server_id).cloned().unwrap_or_default(),
            id: row.id,
            server_id: row.server_id,
            pattern: row.pattern,
            kind: row.kind,
            paused: row.paused,
            created_at_ms: row.created_at_ms,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::catalog::tests::{add_server, conn, tool};
    use crate::mcp::rules::NewRule;
    use crate::mcp::trust;
    use serde_json::json;

    fn state_of(db: &Connection, name: &str) -> String {
        tool_views(db, "s1")
            .unwrap()
            .into_iter()
            .find(|v| v.name == name)
            .unwrap()
            .approval_state
    }

    #[test]
    fn tool_approval_state_reflects_rules() {
        let mut db = conn();
        add_server(
            &mut db,
            "s1",
            "files",
            &[
                tool("read", "Read", json!({})),
                tool("write", "Write", json!({})),
            ],
        );
        rules::upsert(
            &db,
            &NewRule {
                server_id: "s1",
                project_id: None,
                pattern: "mcp__files__read",
                tool_name: Some("read"),
                kind: RuleKind::Allow,
            },
            1,
        )
        .unwrap();
        assert_eq!(state_of(&db, "read"), TOOL_APPROVAL_ALWAYS);
        assert_eq!(state_of(&db, "write"), TOOL_APPROVAL_ASK);
        trust::on_fingerprint_changed(&db, "s1").unwrap();
        assert_eq!(state_of(&db, "read"), TOOL_APPROVAL_PAUSED);
        assert!(rule_views(&db).unwrap().iter().all(|rule| rule.paused));
    }

    /// 服务器级 allow 覆盖全部工具（与判定一致，硬规则 1），含未声明注解与破坏性工具。
    #[test]
    fn server_rule_shows_always_for_every_tool() {
        let mut db = conn();
        add_server(
            &mut db,
            "s1",
            "files",
            &[
                tool("read", "Read", json!({"readOnlyHint": true})),
                tool("write", "Write", json!({})),
                tool("touch", "Touch", json!({"destructiveHint": false})),
                tool("wipe", "Wipe", json!({"destructiveHint": true})),
            ],
        );
        rules::upsert(
            &db,
            &NewRule {
                server_id: "s1",
                project_id: None,
                pattern: "mcp__files__*",
                tool_name: None,
                kind: RuleKind::Allow,
            },
            1,
        )
        .unwrap();
        assert_eq!(state_of(&db, "read"), TOOL_APPROVAL_ALWAYS);
        assert_eq!(state_of(&db, "touch"), TOOL_APPROVAL_ALWAYS);
        assert_eq!(state_of(&db, "write"), TOOL_APPROVAL_ALWAYS);
        assert_eq!(state_of(&db, "wipe"), TOOL_APPROVAL_ALWAYS);
    }
}
