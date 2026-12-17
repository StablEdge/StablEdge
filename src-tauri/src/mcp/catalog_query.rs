//! 目录检索与取定义（§12.3）：`/secure/mcp/search`、`/secure/mcp/describe`。
//!
//! 打分只用宿主可控的字段（名称、title、描述、参数名），服务器自报文本先清理再进模型。
//! 防抢排名：单个服务器在一次结果里最多 [`SEARCH_MAX_PER_SERVER`] 条。

use super::catalog::{Catalog, CatalogTool};
use super::codes::{McpError, McpResult, LOCAL_MCP_INVALID_ARGUMENTS};
use super::constants::{
    DESCRIBE_MAX_NAMES, DESCRIPTION_MAX_CHARS, INSTRUCTIONS_MAX_CHARS, SCHEMA_INLINE_MAX_BYTES,
    SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, SEARCH_MAX_PER_SERVER, SUMMARY_MAX_CHARS,
};
use super::constants_text::CATALOG_KIND_MCP;
use super::gateway_types::{
    DescribeRequest, DescribeResponse, DescribedTool, SearchItem, SearchRequest, SearchResponse,
};
use super::text_clean::{clean_text, single_line, truncate_chars};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const PREFIX_SERVER: &str = "server:";
const PREFIX_SELECT: &str = "select:";
const SELECT_SEPARATOR: char = ',';
const SCORE_NAME_EXACT: u32 = 100;
const SCORE_NAME: u32 = 10;
const SCORE_TITLE: u32 = 6;
const SCORE_PARAM: u32 = 4;
const SCORE_DESCRIPTION: u32 = 2;
const SCHEMA_PROPERTIES: &str = "properties";
const SCHEMA_REQUIRED: &str = "required";
const SCHEMA_TYPE: &str = "type";
/// 过大 schema 被精简时附在 `description` 字段里的提示（给模型看，英文）。
const SCHEMA_TRIMMED_NOTE: &str = "inputSchema exceeded 8 KB; only top-level properties are shown";

fn param_names(tool: &CatalogTool) -> Vec<String> {
    tool.tool
        .input_schema
        .get(SCHEMA_PROPERTIES)
        .and_then(Value::as_object)
        .map(|props| props.keys().map(|k| k.to_lowercase()).collect())
        .unwrap_or_default()
}

fn score(tool: &CatalogTool, terms: &[String]) -> u32 {
    let name = tool.tool.name.to_lowercase();
    let canonical = tool.canonical.to_lowercase();
    let title = tool
        .tool
        .title
        .as_deref()
        .unwrap_or_default()
        .to_lowercase();
    let description = tool
        .tool
        .description
        .as_deref()
        .unwrap_or_default()
        .to_lowercase();
    let params = param_names(tool);
    let mut total = 0;
    for term in terms {
        if *term == name || *term == canonical {
            total += SCORE_NAME_EXACT;
        } else if name.contains(term.as_str()) || canonical.contains(term.as_str()) {
            total += SCORE_NAME;
        }
        if title.contains(term.as_str()) {
            total += SCORE_TITLE;
        }
        if params.iter().any(|p| p.contains(term.as_str())) {
            total += SCORE_PARAM;
        }
        if description.contains(term.as_str()) {
            total += SCORE_DESCRIPTION;
        }
    }
    total
}

fn summary(tool: &CatalogTool) -> String {
    let raw = tool
        .tool
        .description
        .as_deref()
        .or(tool.tool.title.as_deref())
        .unwrap_or_default();
    truncate_chars(&single_line(raw), SUMMARY_MAX_CHARS)
}

fn search_item(catalog: &Catalog, tool: &CatalogTool, first_of_server: bool) -> SearchItem {
    let server_note = first_of_server
        .then(|| {
            catalog
                .server(&tool.server_id)
                .and_then(|s| s.instructions())
        })
        .flatten()
        .map(|text| truncate_chars(&clean_text(text), INSTRUCTIONS_MAX_CHARS))
        .filter(|text| !text.is_empty());
    SearchItem {
        name: tool.canonical.clone(),
        kind: CATALOG_KIND_MCP,
        server: tool.server_name.clone(),
        scope: tool.scope.clone(),
        summary: summary(tool),
        annotations: tool.annotations(),
        annotations_self_reported: true,
        server_note,
    }
}

/// 解析 `server:<name> 其余词` / `select:a,b`。
fn parse_query(raw: &str) -> (Option<String>, Option<Vec<String>>, Vec<String>) {
    let mut server = None;
    let mut select = None;
    let mut terms = Vec::new();
    for word in raw.split_whitespace() {
        let lower = word.to_lowercase();
        if let Some(name) = lower.strip_prefix(PREFIX_SERVER) {
            server = Some(name.to_owned());
        } else if let Some(names) = word.strip_prefix(PREFIX_SELECT) {
            select = Some(
                names
                    .split(SELECT_SEPARATOR)
                    .map(str::trim)
                    .filter(|n| !n.is_empty())
                    .map(str::to_owned)
                    .collect(),
            );
        } else {
            terms.push(lower);
        }
    }
    (server, select, terms)
}

pub fn search(catalog: &Catalog, request: &SearchRequest) -> SearchResponse {
    let limit = request
        .limit
        .unwrap_or(SEARCH_DEFAULT_LIMIT)
        .clamp(1, SEARCH_MAX_LIMIT);
    let (query_server, select, terms) = parse_query(&request.query);
    let server_filter = request
        .server
        .clone()
        .map(|s| s.to_lowercase())
        .or(query_server);
    let in_server = |tool: &&CatalogTool| {
        server_filter
            .as_deref()
            .is_none_or(|s| tool.server_name == s)
    };
    let mut ranked: Vec<(u32, &CatalogTool)> = match &select {
        Some(names) => names
            .iter()
            .filter_map(|name| catalog.tool(name))
            .filter(in_server)
            .map(|tool| (u32::MAX, tool))
            .collect(),
        None => catalog
            .tools
            .iter()
            .filter(in_server)
            .map(|tool| {
                (
                    if terms.is_empty() {
                        1
                    } else {
                        score(tool, &terms)
                    },
                    tool,
                )
            })
            .filter(|(score, _)| *score > 0)
            .collect(),
    };
    if select.is_none() {
        ranked.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.canonical.cmp(&b.1.canonical))
        });
    }
    let mut per_server: HashMap<&str, usize> = HashMap::new();
    let mut noted: HashSet<&str> = HashSet::new();
    let mut items = Vec::new();
    for (_, tool) in ranked {
        let count = per_server.entry(tool.server_id.as_str()).or_default();
        if select.is_none() && *count >= SEARCH_MAX_PER_SERVER {
            continue;
        }
        *count += 1;
        let first = noted.insert(tool.server_id.as_str());
        items.push(search_item(catalog, tool, first));
        if items.len() >= limit {
            break;
        }
    }
    SearchResponse { items }
}

/// schema 过大时只保留顶层属性的 type 与 required。
fn inline_schema(schema: &Value) -> (Value, bool) {
    let size = serde_json::to_vec(schema).map_or(usize::MAX, |bytes| bytes.len());
    if size <= SCHEMA_INLINE_MAX_BYTES {
        return (schema.clone(), false);
    }
    let properties: serde_json::Map<String, Value> = schema
        .get(SCHEMA_PROPERTIES)
        .and_then(Value::as_object)
        .map(|props| {
            props
                .iter()
                .map(|(key, prop)| {
                    let kind = prop.get(SCHEMA_TYPE).cloned().unwrap_or(Value::Null);
                    (key.clone(), json!({ SCHEMA_TYPE: kind }))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut trimmed = json!({ SCHEMA_TYPE: "object", SCHEMA_PROPERTIES: properties });
    if let Some(required) = schema.get(SCHEMA_REQUIRED) {
        trimmed[SCHEMA_REQUIRED] = required.clone();
    }
    (trimmed, true)
}

pub fn describe(catalog: &Catalog, request: &DescribeRequest) -> McpResult<DescribeResponse> {
    if request.names.len() > DESCRIBE_MAX_NAMES {
        return Err(McpError::new(
            LOCAL_MCP_INVALID_ARGUMENTS,
            format!("at most {DESCRIBE_MAX_NAMES} names per describe"),
        ));
    }
    let tools = request
        .names
        .iter()
        .filter_map(|name| catalog.tool(name))
        .map(|tool| {
            let (input_schema, trimmed) = inline_schema(&tool.tool.input_schema);
            let mut description = truncate_chars(
                &clean_text(tool.tool.description.as_deref().unwrap_or_default()),
                DESCRIPTION_MAX_CHARS,
            );
            if trimmed {
                description = format!("{description}\n({SCHEMA_TRIMMED_NOTE})");
            }
            DescribedTool {
                name: tool.canonical.clone(),
                server: tool.server_name.clone(),
                title: tool.tool.title.as_deref().map(single_line),
                description,
                input_schema,
                annotations: tool.annotations(),
            }
        })
        .collect();
    Ok(DescribeResponse { tools })
}

#[cfg(test)]
#[path = "catalog_query_tests.rs"]
mod tests;
