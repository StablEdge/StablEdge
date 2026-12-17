//! 设置页写操作之二（§10.2、§10.3、§11.1）：工具开关与变更确认、审批规则、专用密钥。
//!
//! 这些改动都不影响启动指纹：工具开关即时生效不重启；密钥变化停掉进程，下次调用用新值启动。

use super::codes::{McpError, McpResult, LOCAL_MCP_TOOL_NOT_FOUND};
use super::config::credentials::{canonical_key, display_name, infer_kind, is_header_key};
use super::config::store;
use super::naming::canonical_tool_map;
use super::rules::{self, NewRule};
use super::rules_eval::RuleKind;
use super::service::McpService;
use super::snapshot;
use super::types::{McpCredentialMeta, McpCredentialSource, McpServerDraft, McpToolView};
use rusqlite::Connection;
use std::collections::{BTreeSet, HashMap};

/// 单条写入后更新元数据：来源记为手动填写、刷新更新时间；没有元数据时按名称和值推断类型。
/// 键不合法（前面 `secrets.set` 已拒）时返回 `false`。
fn mark_manual(draft: &mut McpServerDraft, key: &str, value: &str, now_ms: i64) -> bool {
    let Some(key) = canonical_key(key) else {
        return false;
    };
    let kind = draft.credentials.get(&key).map_or_else(
        || infer_kind(is_header_key(&key), &display_name(draft, &key), Some(value)),
        |meta| meta.kind,
    );
    draft.credentials.insert(
        key,
        McpCredentialMeta {
            kind,
            source: McpCredentialSource::Manual,
            updated_at_ms: Some(now_ms),
        },
    );
    true
}

/// 工具开关只改 `disabledTools` / `enabledTools`，不影响指纹。
fn toggle_tool(draft: &mut McpServerDraft, tool: &str, enabled: bool) {
    draft.disabled_tools.retain(|name| name != tool);
    if enabled {
        if let Some(list) = draft.enabled_tools.as_mut() {
            if !list.iter().any(|name| name == tool) {
                list.push(tool.to_owned());
            }
        }
    } else {
        draft.disabled_tools.push(tool.to_owned());
    }
}

/// 给选中的工具各写一条工具级「始终允许」规则（已有的不重复写），返回涉及的工具数。
/// 只写工具级、不写服务器级：硬规则不变，以后新增的工具仍要问。名单里有快照中没有的工具时
/// 整批拒绝、一条不写（用户 11-17 拍板的 B2：安装卡勾选 / 「信任全部工具」）。
pub(super) fn allow_tools_in(
    conn: &mut Connection,
    server_id: &str,
    tools: &[String],
    now_ms: i64,
) -> McpResult<u32> {
    let record = store::require(conn, server_id)?;
    let names: Vec<String> = snapshot::list(conn, server_id)?
        .into_iter()
        .map(|row| row.tool.name)
        .collect();
    let canonical: HashMap<String, String> = canonical_tool_map(&record.draft.name, &names)
        .into_iter()
        .map(|(canonical, original)| (original, canonical))
        .collect();
    let wanted: BTreeSet<&String> = tools.iter().collect();
    if let Some(missing) = wanted.iter().find(|tool| !canonical.contains_key(**tool)) {
        return Err(McpError::new(
            LOCAL_MCP_TOOL_NOT_FOUND,
            format!("MCP tool `{missing}` not found"),
        ));
    }
    let tx = conn.transaction()?;
    for tool in &wanted {
        let pattern =
            rules::display_pattern(&record.draft.name, canonical.get(*tool).map(String::as_str));
        let rule = NewRule {
            server_id,
            project_id: record.draft.project_id.as_deref(),
            pattern: &pattern,
            tool_name: Some(tool.as_str()),
            kind: RuleKind::Allow,
        };
        rules::upsert(&tx, &rule, now_ms)?;
    }
    tx.commit()?;
    Ok(u32::try_from(wanted.len()).unwrap_or(u32::MAX))
}

impl McpService {
    /// `refresh = true` 时启动（或复用）进程重新拉目录。
    // TODO(2026-10-31): rmcp 3.8.0 不暴露 clear_response_cache，ttl 内刷新可能拿到旧目录（界面标「可能过时」）。
    pub async fn list_tools(
        &self,
        server_id: String,
        refresh: bool,
    ) -> McpResult<Vec<McpToolView>> {
        if refresh {
            let conn = self.ensure_connected(&server_id).await?;
            let auto = self
                .db(|db| Ok(super::policy::load(db)?.new_tools_auto_enabled))
                .await?;
            self.sync_tools(&server_id, &conn, auto).await?;
        }
        self.db(move |conn| super::service_view_tools::tool_views(conn, &server_id))
            .await
    }

    pub async fn set_tool_enabled(
        &self,
        server_id: String,
        tool: String,
        enabled: bool,
    ) -> McpResult<()> {
        self.db(move |conn| {
            let record = store::require(conn, &server_id)?;
            let mut draft = record.draft;
            toggle_tool(&mut draft, &tool, enabled);
            store::update_config(
                conn,
                &server_id,
                &draft,
                record.launch_fingerprint.as_deref(),
                super::now_ms(),
            )
        })
        .await
    }

    /// 确认新增 / 变更的工具（`tools = None` 全部）。
    pub async fn accept_tool_changes(
        &self,
        server_id: String,
        tools: Option<Vec<String>>,
    ) -> McpResult<u32> {
        let accepted = self
            .db(move |conn| snapshot::accept(conn, &server_id, tools.as_deref()))
            .await?;
        Ok(u32::try_from(accepted).unwrap_or(u32::MAX))
    }

    /// 批量「始终允许」选中的工具（见 [`allow_tools_in`]）。
    pub async fn allow_tools(&self, server_id: String, tools: Vec<String>) -> McpResult<u32> {
        self.db(move |conn| allow_tools_in(conn, &server_id, &tools, super::now_ms()))
            .await
    }

    pub async fn delete_rule(&self, rule_id: String) -> McpResult<bool> {
        self.db(move |conn| rules::delete(conn, &rule_id)).await
    }

    /// 「重置全部 MCP 选择」：删除全部审批规则与「本对话内允许」（服务器信任保留）。
    pub async fn reset_choices(&self) -> McpResult<u32> {
        self.approvals.clear();
        let removed = self.db(|conn| rules::delete_all(conn)).await?;
        Ok(u32::try_from(removed).unwrap_or(u32::MAX))
    }

    /// 写专用密钥（旧的单条入口，值原样写入）；元数据记为「手动填写」。正在运行的进程停掉，
    /// 下次调用用新值启动。元数据不进指纹，所以配置里的指纹原样写回。
    pub async fn set_secret(&self, server_id: String, key: String, value: String) -> McpResult<()> {
        let id = server_id.clone();
        self.with_secrets(move |secrets, conn| {
            let record = store::require(conn, &id)?;
            secrets.set(&id, &key, &value)?;
            let mut draft = record.draft;
            if mark_manual(&mut draft, &key, &value, super::now_ms()) {
                store::update_config(
                    conn,
                    &id,
                    &draft,
                    record.launch_fingerprint.as_deref(),
                    super::now_ms(),
                )?;
            }
            Ok(())
        })
        .await?;
        self.stop_with_reason(&server_id, false, "secret updated")
            .await;
        Ok(())
    }

    pub async fn delete_secret(&self, server_id: String, key: String) -> McpResult<()> {
        let id = server_id.clone();
        self.with_secrets(move |secrets, conn| {
            secrets.delete(&id, &key)?;
            let record = store::require(conn, &id)?;
            let mut draft = record.draft;
            let removed = canonical_key(&key).and_then(|key| draft.credentials.remove(&key));
            if removed.is_some() {
                store::update_config(
                    conn,
                    &id,
                    &draft,
                    record.launch_fingerprint.as_deref(),
                    super::now_ms(),
                )?;
            }
            Ok(())
        })
        .await?;
        self.stop_with_reason(&server_id, false, "secret removed")
            .await;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::catalog::tests::{add_server, conn, tool};
    use serde_json::json;

    fn allowed(db: &Connection) -> Vec<(Option<String>, String)> {
        let mut rows: Vec<_> = rules::list_for_server(db, "s1")
            .unwrap()
            .into_iter()
            .filter(|r| r.kind == RuleKind::Allow.as_str())
            .map(|r| (r.tool_name, r.pattern))
            .collect();
        rows.sort();
        rows
    }

    #[test]
    fn allow_tools_writes_one_tool_rule_each_and_never_a_server_rule() {
        let mut db = conn();
        add_server(
            &mut db,
            "s1",
            "files",
            &[
                tool("read", "Read", json!({"readOnlyHint": true})),
                tool("write", "Write", json!({})),
                tool("look", "Look", json!({})),
            ],
        );
        let picked = vec!["write".to_owned(), "look".to_owned(), "write".to_owned()];
        assert_eq!(allow_tools_in(&mut db, "s1", &picked, 1).unwrap(), 2);
        assert_eq!(
            allowed(&db),
            vec![
                (Some("look".to_owned()), "mcp__files__look".to_owned()),
                (Some("write".to_owned()), "mcp__files__write".to_owned()),
            ]
        );
        // 再写一次不重复
        allow_tools_in(&mut db, "s1", &picked, 2).unwrap();
        assert_eq!(allowed(&db).len(), 2);
    }

    #[test]
    fn allow_tools_rejects_unknown_tool_and_writes_nothing() {
        let mut db = conn();
        add_server(&mut db, "s1", "files", &[tool("read", "Read", json!({}))]);
        let err =
            allow_tools_in(&mut db, "s1", &["read".to_owned(), "ghost".to_owned()], 1).unwrap_err();
        assert_eq!(err.code, LOCAL_MCP_TOOL_NOT_FOUND);
        assert!(allowed(&db).is_empty());
    }

    #[test]
    fn toggling_tools_respects_allow_list() {
        let mut draft = McpServerDraft::named("x");
        toggle_tool(&mut draft, "a", false);
        assert_eq!(draft.disabled_tools, vec!["a".to_owned()]);
        toggle_tool(&mut draft, "a", true);
        assert!(draft.disabled_tools.is_empty());
        assert!(
            draft.enabled_tools.is_none(),
            "no allow-list is created implicitly"
        );
        draft.enabled_tools = Some(vec![]);
        toggle_tool(&mut draft, "b", true);
        assert_eq!(draft.enabled_tools, Some(vec!["b".to_owned()]));
    }
}
