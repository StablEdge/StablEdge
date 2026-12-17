//! 导入解析（§7.1）：`mcpServers`（Claude / Cursor）、`servers`（VS Code）、单服务器片段、
//! Cursor / VS Code 安装链接。只解析不执行；明文密钥移出配置，值只留在 [`ParsedItem::secrets`]。

use super::super::constants::{CONFIG_LIST_MAX_ITEMS, IMPORT_MAX_SERVERS, IMPORT_TEXT_MAX_BYTES};
use super::super::constants_credentials::SE_FIELD_CREDENTIALS;
use super::super::constants_text::{
    DEEPLINK_CONFIG_PARAM, DEEPLINK_CURSOR_PREFIX, DEEPLINK_VSCODE_PREFIX, IMPORT_FALLBACK_NAME,
    IMPORT_IGNORED_FIELDS, IMPORT_KEY_MCP_SERVERS, IMPORT_KEY_NAME, IMPORT_KEY_SERVERS,
    IMPORT_KEY_STABLEDGE, TRANSPORT_HTTP, TRANSPORT_HTTP_ALIASES, TRANSPORT_SSE, TRANSPORT_STDIO,
    VAR_WORKSPACE_BASENAME, VAR_WORKSPACE_FOLDER,
};
use super::super::naming::{normalize_server_name, unique_server_name};
use super::super::types::{McpImportItem, McpImportPreview, McpServerDraft};
use super::credentials::{import_meta, move_plaintext, parse_meta};
use super::remote::is_remote_transport;
use super::stabledge_fields::apply_stabledge;
use base64::Engine;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};

/// 解析出的一条：预览项 + 要写进钥匙串的 (slot, 明文)。明文永不回前端。
#[derive(Debug, Clone)]
pub struct ParsedItem {
    pub item: McpImportItem,
    pub secrets: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedImport {
    pub items: Vec<ParsedItem>,
    pub errors: Vec<String>,
}

impl ParsedImport {
    pub fn preview(&self) -> McpImportPreview {
        McpImportPreview {
            items: self
                .items
                .iter()
                .map(|parsed| parsed.item.clone())
                .collect(),
            errors: self.errors.clone(),
        }
    }
}

/// `taken`：当前作用域已有的服务器名（重名自动加后缀并在预览里标出）。
pub fn parse_import(text: &str, taken: &HashSet<String>) -> ParsedImport {
    let mut out = ParsedImport::default();
    if text.len() > IMPORT_TEXT_MAX_BYTES {
        out.errors
            .push(format!("import text exceeds {IMPORT_TEXT_MAX_BYTES} bytes"));
        return out;
    }
    let entries = match top_level_entries(text.trim()) {
        Ok(entries) => entries,
        Err(error) => {
            out.errors.push(error);
            return out;
        }
    };
    if entries.len() > IMPORT_MAX_SERVERS {
        out.errors
            .push(format!("at most {IMPORT_MAX_SERVERS} servers per import"));
        return out;
    }
    let mut used = taken.clone();
    for (original, value) in entries {
        match parse_server(&original, &value, &mut used) {
            Ok(parsed) => out.items.push(parsed),
            Err(error) => out.errors.push(format!("{original}: {error}")),
        }
    }
    out
}

fn top_level_entries(text: &str) -> Result<Vec<(String, Value)>, String> {
    if let Some(entries) = parse_deeplink(text)? {
        return Ok(entries);
    }
    let value: Value = serde_json::from_str(text).map_err(|e| format!("invalid JSON: {e}"))?;
    let Value::Object(root) = value else {
        return Err("import JSON must be an object".into());
    };
    for key in [IMPORT_KEY_MCP_SERVERS, IMPORT_KEY_SERVERS] {
        if let Some(servers) = root.get(key) {
            let Value::Object(servers) = servers else {
                return Err(format!("`{key}` must be an object"));
            };
            return Ok(servers
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect());
        }
    }
    if root.contains_key("command") || root.contains_key("url") {
        let name = root
            .get(IMPORT_KEY_NAME)
            .and_then(Value::as_str)
            .unwrap_or(IMPORT_FALLBACK_NAME)
            .to_owned();
        return Ok(vec![(name, Value::Object(root))]);
    }
    // Claude `add-json` 风格：`{ "<name>": { command… } }`
    if root
        .values()
        .all(|v| v.get("command").is_some() || v.get("url").is_some())
        && !root.is_empty()
    {
        return Ok(root.into_iter().collect());
    }
    Err("no `mcpServers` / `servers` object or server snippet found".into())
}

/// 安装链接：`cursor://…/mcp/install?name=X&config=<base64 JSON>`、`vscode:mcp/install?<JSON>`。
fn parse_deeplink(text: &str) -> Result<Option<Vec<(String, Value)>>, String> {
    if let Some(query) = text.strip_prefix(DEEPLINK_VSCODE_PREFIX) {
        let decoded = urlencoding::decode(query).map_err(|e| format!("bad link: {e}"))?;
        let value: Value =
            serde_json::from_str(&decoded).map_err(|e| format!("bad link JSON: {e}"))?;
        let name = value
            .get(IMPORT_KEY_NAME)
            .and_then(Value::as_str)
            .unwrap_or(IMPORT_FALLBACK_NAME)
            .to_owned();
        return Ok(Some(vec![(name, value)]));
    }
    if !text.starts_with(DEEPLINK_CURSOR_PREFIX) {
        return Ok(None);
    }
    let url = url::Url::parse(text).map_err(|e| format!("bad link: {e}"))?;
    let mut name = IMPORT_FALLBACK_NAME.to_owned();
    let mut config = None;
    for (key, value) in url.query_pairs() {
        if key == IMPORT_KEY_NAME {
            name = value.into_owned();
        } else if key == DEEPLINK_CONFIG_PARAM {
            config = Some(value.into_owned());
        }
    }
    let config = config.ok_or("link has no config parameter")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(config.trim())
        .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(config.trim()))
        .map_err(|e| format!("bad link config: {e}"))?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("bad link config JSON: {e}"))?;
    Ok(Some(vec![(name, value)]))
}

fn string_map(value: Option<&Value>, field: &str) -> Result<BTreeMap<String, String>, String> {
    let Some(value) = value else {
        return Ok(BTreeMap::new());
    };
    let Value::Object(map) = value else {
        return Err(format!("`{field}` must be an object"));
    };
    if map.len() > CONFIG_LIST_MAX_ITEMS {
        return Err(format!("`{field}` has too many entries"));
    }
    map.iter()
        .map(|(k, v)| match v {
            Value::String(s) => Ok((k.clone(), s.clone())),
            Value::Number(_) | Value::Bool(_) => Ok((k.clone(), v.to_string())),
            _ => Err(format!("`{field}.{k}` must be a string")),
        })
        .collect()
}

fn transport_of(obj: &Map<String, Value>) -> Result<String, String> {
    match obj.get("type").and_then(Value::as_str) {
        Some(TRANSPORT_STDIO) => Ok(TRANSPORT_STDIO.into()),
        Some(TRANSPORT_SSE) => Ok(TRANSPORT_SSE.into()),
        Some(kind) if TRANSPORT_HTTP_ALIASES.contains(&kind) => Ok(TRANSPORT_HTTP.into()),
        Some(other) => Err(format!("unknown transport type `{other}`")),
        None if obj.contains_key("command") => Ok(TRANSPORT_STDIO.into()),
        None if obj.contains_key("url") => Ok(TRANSPORT_HTTP.into()),
        None => Err("server needs `command` or `url`".into()),
    }
}

const KNOWN_FIELDS: &[&str] = &[
    "type",
    "command",
    "args",
    "env",
    "cwd",
    "envFile",
    "url",
    "headers",
    IMPORT_KEY_STABLEDGE,
    IMPORT_KEY_NAME,
];

fn parse_server(
    original: &str,
    value: &Value,
    used: &mut HashSet<String>,
) -> Result<ParsedItem, String> {
    let Value::Object(obj) = value else {
        return Err("server entry must be an object".into());
    };
    let normalized = normalize_server_name(original, IMPORT_FALLBACK_NAME);
    let name = unique_server_name(&normalized, used).ok_or("no free server name")?;
    let conflict = name != normalized;
    used.insert(name.clone());

    let mut draft = McpServerDraft::named(&name);
    draft.transport = transport_of(obj)?;
    draft.command = obj
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_owned);
    draft.args = match obj.get("args") {
        None => Vec::new(),
        Some(Value::Array(items)) if items.len() <= CONFIG_LIST_MAX_ITEMS => items
            .iter()
            .map(|v| {
                v.as_str()
                    .map(str::to_owned)
                    .ok_or("`args` must be strings")
            })
            .collect::<Result<_, _>>()?,
        Some(_) => return Err("`args` must be a string array".into()),
    };
    draft.cwd = obj.get("cwd").and_then(Value::as_str).map(str::to_owned);
    draft.env_file = obj
        .get("envFile")
        .and_then(Value::as_str)
        .map(str::to_owned);
    draft.url = obj.get("url").and_then(Value::as_str).map(str::to_owned);
    draft.env = string_map(obj.get("env"), "env")?;
    draft.headers = string_map(obj.get("headers"), "headers")?;

    let mut warnings = Vec::new();
    let mut unsupported = Vec::new();
    if let Some(Value::Object(se)) = obj.get(IMPORT_KEY_STABLEDGE) {
        apply_stabledge(&mut draft, se, &mut warnings);
    }
    for (key, value) in obj {
        if KNOWN_FIELDS.contains(&key.as_str()) {
            continue;
        }
        if IMPORT_IGNORED_FIELDS.contains(&key.as_str()) {
            unsupported.push(key.clone());
        }
        draft.extra.insert(key.clone(), value.clone());
    }
    if is_remote_transport(&draft.transport) && draft.url.as_deref().unwrap_or("").is_empty() {
        return Err(format!("{} server needs `url`", draft.transport));
    }
    if draft.transport == TRANSPORT_STDIO && draft.command.as_deref().unwrap_or("").is_empty() {
        return Err("stdio server needs `command`".into());
    }
    let all_text = std::iter::once(draft.command.clone().unwrap_or_default())
        .chain(draft.args.iter().cloned())
        .chain(draft.cwd.iter().cloned())
        .collect::<Vec<_>>()
        .join(" ");
    if all_text.contains(VAR_WORKSPACE_FOLDER) || all_text.contains(VAR_WORKSPACE_BASENAME) {
        warnings.push("`${workspaceFolder}` only resolves for project-local servers".into());
    }

    let se = obj.get(IMPORT_KEY_STABLEDGE).and_then(Value::as_object);
    let declared = parse_meta(
        se.and_then(|se| se.get(SE_FIELD_CREDENTIALS)),
        &mut warnings,
    );
    let (mut secrets, secret_keys) = move_plaintext(&mut draft, &name, &declared);
    import_meta(&mut draft, &mut secrets, declared, &mut warnings);
    Ok(ParsedItem {
        item: McpImportItem {
            original_name: original.to_owned(),
            renamed: name != original,
            name,
            conflict,
            draft,
            secret_keys,
            warnings,
            unsupported,
        },
        secrets,
    })
}

#[cfg(test)]
#[path = "import_tests.rs"]
mod tests;
