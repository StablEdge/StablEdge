//! 网关目录按 identity_bearing 过滤（0.4.7 P3，方案 §3.2）：外部会话（IM 渠道 / 远程控制、外部任务、
//! 没带对话）看不到、调不了带本人身份的远程 MCP 服务器的工具。
//!
//! 判定数据在 `cli/identity_rules.json`（`remote_mcp` 条目的 URL 前缀），这里只做通用匹配：
//! 远程服务器看 `url`，stdio 桥接（`npx mcp-remote <url>` 一类）看命令与参数。
//! TODO(P2b)：`McpServerDraft.catalog_id` 落地后按目录 id 判定，URL 只作兜底。

use super::catalog::{Catalog, CatalogServer};
use crate::cli::identity_rules::mcp_identity_bearing;

/// 这个服务器是不是带本人身份。
pub fn server_identity_bearing(server: &CatalogServer) -> bool {
    let draft = &server.record.draft;
    let mut words: Vec<String> = draft.command.iter().cloned().collect();
    words.extend(draft.args.iter().cloned());
    mcp_identity_bearing(draft.url.as_deref(), &words)
}

impl Catalog {
    /// 去掉带本人身份的服务器及其工具（外部会话用；去掉的服务器也不会被冷启动拉目录）。
    pub fn without_identity_bearing(mut self) -> Self {
        let hidden: Vec<String> = self
            .servers
            .iter()
            .filter(|server| server_identity_bearing(server))
            .map(|server| server.record.id.clone())
            .collect();
        if hidden.is_empty() {
            return self;
        }
        self.servers
            .retain(|server| !hidden.contains(&server.record.id));
        self.tools.retain(|tool| !hidden.contains(&tool.server_id));
        self
    }

    /// 规范名对应的工具是否属于带本人身份的服务器；目录里没有这个工具时为 `false`
    /// （调用链路随后按「工具不存在」拒绝）。
    pub fn tool_identity_bearing(&self, canonical: &str) -> bool {
        self.tool(canonical)
            .and_then(|tool| self.server(&tool.server_id))
            .is_some_and(server_identity_bearing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::catalog::CatalogTool;
    use crate::mcp::snapshot::ToolDef;
    use crate::mcp::types::{McpServerDraft, McpServerRecord};

    fn server(id: &str, url: Option<&str>, command: Option<&str>, args: &[&str]) -> CatalogServer {
        let mut draft = McpServerDraft::named(id);
        draft.url = url.map(str::to_owned);
        draft.command = command.map(str::to_owned);
        draft.args = args.iter().map(|a| (*a).to_owned()).collect();
        CatalogServer {
            record: McpServerRecord {
                id: id.into(),
                draft,
                enabled: true,
                source: "manual".into(),
                launch_fingerprint: None,
                protocol_hint: None,
                server_info: None,
                created_at_ms: 1,
                updated_at_ms: 1,
            },
            has_snapshot: true,
        }
    }

    fn tool(server_id: &str, canonical: &str) -> CatalogTool {
        CatalogTool {
            canonical: canonical.into(),
            server_id: server_id.into(),
            server_name: server_id.into(),
            scope: "account".into(),
            tool: ToolDef {
                name: canonical.into(),
                title: None,
                description: None,
                input_schema: serde_json::json!({"type": "object"}),
                output_schema: None,
                annotations: serde_json::json!({}),
                meta: None,
            },
            previous: None,
            changed: false,
        }
    }

    fn catalog() -> Catalog {
        Catalog {
            servers: vec![
                server("linear", Some("https://MCP.linear.app/mcp"), None, &[]),
                server(
                    "bridge",
                    None,
                    Some("npx"),
                    &["-y", "mcp-remote", "https://mcp.linear.app/sse"],
                ),
                server("bare", Some("https://mcp.linear.app"), None, &[]),
                server("local", None, Some("node"), &["server.js"]),
                server(
                    "lookalike",
                    Some("https://mcp.linear.app.evil.example/mcp"),
                    None,
                    &[],
                ),
            ],
            tools: vec![
                tool("linear", "linear__create_issue"),
                tool("bridge", "bridge__list_issues"),
                tool("bare", "bare__list_issues"),
                tool("local", "local__read"),
                tool("lookalike", "lookalike__read"),
            ],
        }
    }

    #[test]
    fn identity_servers_are_detected_by_url_or_bridge_args() {
        let catalog = catalog();
        let flags: Vec<(String, bool)> = catalog
            .servers
            .iter()
            .map(|s| (s.record.id.clone(), server_identity_bearing(s)))
            .collect();
        assert_eq!(
            flags,
            vec![
                ("linear".to_owned(), true),
                ("bridge".to_owned(), true),
                ("bare".to_owned(), true),
                ("local".to_owned(), false),
                ("lookalike".to_owned(), false),
            ]
        );
    }

    #[test]
    fn external_catalog_hides_identity_servers_and_tools() {
        let full = catalog();
        assert!(full.tool_identity_bearing("linear__create_issue"));
        assert!(full.tool_identity_bearing("bridge__list_issues"));
        assert!(!full.tool_identity_bearing("local__read"));
        assert!(!full.tool_identity_bearing("missing__tool"));
        let hidden = full.without_identity_bearing();
        let servers: Vec<&str> = hidden
            .servers
            .iter()
            .map(|s| s.record.id.as_str())
            .collect();
        let tools: Vec<&str> = hidden.tools.iter().map(|t| t.canonical.as_str()).collect();
        assert_eq!(servers, vec!["local", "lookalike"]);
        assert_eq!(tools, vec!["local__read", "lookalike__read"]);
        assert!(hidden.index().servers.iter().all(|s| s.name != "linear"));
    }
}
