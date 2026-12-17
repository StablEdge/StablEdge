//! 网关工具目录（§12.3）：只有**已信任、已启用、可用**的工具进入目录；未信任、被禁用、
//! 被策略拦截、新增未确认、已删除的工具不出现在任何结果里。
//!
//! 目录完全由 user.db 里的配置 + 快照构成，不启动进程（§8.4「有快照时不启动」）。
//! 检索与取定义在 [`super::catalog_query`]。

use super::codes::McpResult;
use super::config::store;
use super::config::{tool_allowed_by_config, validate_draft};
use super::constants::{CHARS_PER_TOKEN_ESTIMATE, INDEX_LINE_MAX_CHARS, INDEX_TOTAL_MAX_TOKENS};
use super::constants_text::{META_REQUIRES_INTERACTION, SCOPE_PROJECT_LOCAL};
use super::gateway_types::{GatewayAnnotations, IndexResponse, IndexServer, IndexUnavailable};
use super::naming::{canonical_tool_map, split_canonical};
use super::policy::{LaunchFacts, McpPolicy};
use super::rules_eval::{RuleKind, ToolFacts};
use super::snapshot::{self, ToolDef};
use super::text_clean::{single_line, truncate_chars};
use super::trust;
use super::types::{McpErrorView, McpServerRecord, McpServerStatus, McpToolState};
use rusqlite::Connection;
use serde_json::Value;
use std::collections::HashMap;

const ANNOTATION_READ_ONLY: &str = "readOnlyHint";
const ANNOTATION_DESTRUCTIVE: &str = "destructiveHint";
const ANNOTATION_IDEMPOTENT: &str = "idempotentHint";
const ANNOTATION_OPEN_WORLD: &str = "openWorldHint";
/// instructions 取首句时的句末标点。
const SENTENCE_ENDS: &[char] = &['.', '。', '!', '！', '?', '？', '\n'];

/// 目录里的一个可用服务器。
#[derive(Debug, Clone)]
pub struct CatalogServer {
    pub record: McpServerRecord,
    /// 已有工具快照；没有时需要启动一次拉目录（§8.4「首次需要工具目录」）。
    pub has_snapshot: bool,
}

impl CatalogServer {
    pub fn name(&self) -> &str {
        &self.record.draft.name
    }

    /// 索引行用途：用户描述 → serverInfo.title → instructions 首句 → 空。
    pub fn purpose(&self) -> String {
        let draft = &self.record.draft;
        let info = self.record.server_info.as_ref();
        let raw = draft
            .description
            .clone()
            .filter(|d| !d.trim().is_empty())
            .or_else(|| info.and_then(|i| i.title.clone()))
            .or_else(|| {
                info.and_then(|i| i.instructions.as_deref())
                    .and_then(|text| text.split(SENTENCE_ENDS).find(|s| !s.trim().is_empty()))
                    .map(str::to_owned)
            })
            .unwrap_or_default();
        truncate_chars(&single_line(&raw), INDEX_LINE_MAX_CHARS)
    }

    pub fn instructions(&self) -> Option<&str> {
        self.record.server_info.as_ref()?.instructions.as_deref()
    }
}

/// 目录里的一个可用工具。
#[derive(Debug, Clone)]
pub struct CatalogTool {
    pub canonical: String,
    pub server_id: String,
    pub server_name: String,
    pub scope: String,
    pub tool: ToolDef,
    /// 定义相对已确认快照有变化（仍可用，但「始终允许」暂停，确认卡给 diff）。
    pub previous: Option<ToolDef>,
    pub changed: bool,
}

fn bool_hint(annotations: &Value, key: &str) -> Option<bool> {
    annotations.get(key).and_then(Value::as_bool)
}

impl CatalogTool {
    pub fn annotations(&self) -> GatewayAnnotations {
        let a = &self.tool.annotations;
        GatewayAnnotations {
            read_only: bool_hint(a, ANNOTATION_READ_ONLY),
            destructive: bool_hint(a, ANNOTATION_DESTRUCTIVE),
            idempotent: bool_hint(a, ANNOTATION_IDEMPOTENT),
            open_world: bool_hint(a, ANNOTATION_OPEN_WORLD),
        }
    }

    pub fn requires_interaction(&self) -> bool {
        self.tool.meta.as_ref().is_some_and(|meta| {
            META_REQUIRES_INTERACTION
                .iter()
                .any(|key| meta.get(*key).and_then(Value::as_bool) == Some(true))
        })
    }

    pub fn facts(&self) -> ToolFacts {
        let annotations = self.annotations();
        let canonical_tool = split_canonical(&self.canonical)
            .map(|(_, tool)| tool.to_owned())
            .unwrap_or_else(|| self.tool.name.clone());
        ToolFacts {
            server_id: self.server_id.clone(),
            server_name: self.server_name.clone(),
            tool: self.tool.name.clone(),
            canonical_tool,
            read_only_hint: annotations.read_only,
            destructive_hint: annotations.destructive,
            requires_interaction: self.requires_interaction(),
            changed: self.changed,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Catalog {
    pub servers: Vec<CatalogServer>,
    pub tools: Vec<CatalogTool>,
}

/// 服务器能否进入目录（不含工具层判断）。`project_id`：当前对话绑定的项目。
fn server_usable(
    conn: &Connection,
    record: &McpServerRecord,
    policy: &McpPolicy,
    project_id: Option<&str>,
) -> McpResult<bool> {
    let draft = &record.draft;
    if !record.enabled {
        return Ok(false);
    }
    if draft.scope == SCOPE_PROJECT_LOCAL && draft.project_id.as_deref() != project_id {
        return Ok(false);
    }
    // 与设置页的 ConfigInvalid 同一口径：配置无效的服务器反正起不来，不进目录。
    if validate_draft(draft).is_err() {
        return Ok(false);
    }
    let facts = LaunchFacts {
        transport: &draft.transport,
        tier: &draft.tier,
        command: draft.command.as_deref().unwrap_or_default(),
        resolved: None,
        args: &draft.args,
        url: draft.url.as_deref(),
    };
    if policy.check_server(&facts).is_err() {
        return Ok(false);
    }
    trust::is_trusted(conn, &record.id, record.launch_fingerprint.as_deref())
}

/// 同名覆盖（§7.3）：`project_local` 优先于 `account`。
fn shadow(records: Vec<McpServerRecord>) -> Vec<McpServerRecord> {
    let mut by_name: HashMap<String, McpServerRecord> = HashMap::new();
    for record in records {
        let name = record.draft.name.clone();
        let replace = by_name
            .get(&name)
            .is_none_or(|kept| kept.draft.scope != SCOPE_PROJECT_LOCAL);
        if replace {
            by_name.insert(name, record);
        }
    }
    let mut out: Vec<McpServerRecord> = by_name.into_values().collect();
    out.sort_by(|a, b| a.draft.name.cmp(&b.draft.name));
    out
}

pub fn load(conn: &Connection, policy: &McpPolicy, project_id: Option<&str>) -> McpResult<Catalog> {
    let mut usable = Vec::new();
    for record in store::list(conn)? {
        if server_usable(conn, &record, policy, project_id)? {
            usable.push(record);
        }
    }
    let mut catalog = Catalog::default();
    for record in shadow(usable) {
        let rows = snapshot::list(conn, &record.id)?;
        let has_snapshot = !rows.is_empty();
        let names: Vec<String> = rows.iter().map(|row| row.tool.name.clone()).collect();
        let reverse: HashMap<String, String> = canonical_tool_map(&record.draft.name, &names)
            .into_iter()
            .map(|(canonical, original)| (original, canonical))
            .collect();
        for row in rows {
            if matches!(row.state, McpToolState::New | McpToolState::Removed)
                || !tool_allowed_by_config(&record.draft, &row.tool.name)
            {
                continue;
            }
            let Some(canonical) = reverse.get(&row.tool.name).cloned() else {
                continue;
            };
            if policy.tool_rule(&canonical, &record.draft.name) == Some(RuleKind::Deny) {
                continue;
            }
            let changed = row.state == McpToolState::Changed;
            catalog.tools.push(CatalogTool {
                canonical,
                server_id: record.id.clone(),
                server_name: record.draft.name.clone(),
                scope: record.draft.scope.clone(),
                previous: if changed { row.accepted } else { None },
                tool: row.tool,
                changed,
            });
        }
        catalog.servers.push(CatalogServer {
            record,
            has_snapshot,
        });
    }
    catalog.tools.sort_by(|a, b| a.canonical.cmp(&b.canonical));
    Ok(catalog)
}

impl Catalog {
    pub fn tool(&self, canonical: &str) -> Option<&CatalogTool> {
        self.tools.iter().find(|tool| tool.canonical == canonical)
    }

    pub fn server(&self, server_id: &str) -> Option<&CatalogServer> {
        self.servers
            .iter()
            .find(|server| server.record.id == server_id)
    }

    /// 服务器级索引：只列至少有一个可用工具的服务器；合计超预算时只列名称。
    pub fn index(&self) -> IndexResponse {
        let mut servers: Vec<IndexServer> = self
            .servers
            .iter()
            .filter(|server| {
                self.tools
                    .iter()
                    .any(|tool| tool.server_id == server.record.id)
            })
            .map(|server| IndexServer {
                name: server.name().to_owned(),
                description: server.purpose(),
            })
            .collect();
        let total_chars: usize = servers
            .iter()
            .map(|s| s.name.chars().count() + s.description.chars().count())
            .sum();
        if total_chars / CHARS_PER_TOKEN_ESTIMATE > INDEX_TOTAL_MAX_TOKENS {
            for server in &mut servers {
                server.description.clear();
            }
        }
        IndexResponse {
            servers,
            catalog_version: None,
            unavailable: Vec::new(),
        }
    }

    /// 在目录里却不在 `listed`（还没有可用工具）的服务器及其运行态；`status_of` 按服务器 id 取运行表，
    /// 没有记录时按空闲。
    pub fn unavailable(
        &self,
        listed: &[IndexServer],
        status_of: impl Fn(&str) -> Option<(McpServerStatus, Option<McpErrorView>)>,
    ) -> Vec<IndexUnavailable> {
        let unlisted = |server: &&CatalogServer| !listed.iter().any(|s| s.name == server.name());
        self.servers
            .iter()
            .filter(unlisted)
            .map(|server| {
                let (state, error) =
                    status_of(&server.record.id).unwrap_or((McpServerStatus::Idle, None));
                IndexUnavailable {
                    name: server.name().to_owned(),
                    state,
                    error_code: error.as_ref().map(|e| e.code.clone()),
                    message: error.map(|e| e.message),
                }
            })
            .collect()
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
pub(crate) mod tests;
