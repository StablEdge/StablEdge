//! 预览（`POST /secure/mcp/install/preview`）：宿主解析、改名、校验、评估风险，签发一次性票据。
//!
//! 顺序：无人值守兜底拒绝 → 明文密钥预检（在 `move_plaintext` 之前，原始 env / headers）→
//! `parse_import` → 断言没有任何值被搬进钥匙串 → 只收本地 stdio → `validate_draft` → 风险码。
//! 审批卡看不到的字段：`cwd` / `envFile` 在解析前整体拒收，`stabledge` 里影响审批 / 信任的四个
//! 字段在解析后、缓存 draft 前剥成默认值（[`super::fields`]）。
//! 预览不写库、不碰钥匙串。

use super::super::client::launch::fingerprint_for;
use super::super::client::search_path::SearchPath;
use super::super::codes::{
    McpError, McpResult, LOCAL_MCP_INSTALL_SECRET_PLAINTEXT, LOCAL_MCP_INSTALL_UNATTENDED_DENIED,
    LOCAL_MCP_POLICY_BLOCKED, LOCAL_MCP_TRANSPORT_UNSUPPORTED,
};
use super::super::config::import::{parse_import, ParsedItem};
use super::super::config::interpolate::is_reference;
use super::super::config::secret_like::{is_credential_name, is_secret_value};
use super::super::config::{store, validate_draft};
use super::super::constants_text::{IMPORT_KEY_MCP_SERVERS, SCOPE_ACCOUNT, TRANSPORT_STDIO};
use super::super::policy;
use super::constants::MESSAGE_SEPARATOR;
use super::dto::{InstallPreviewRequest, PreviewServer};
use super::fields::{check_forbidden, strip_agent_overrides};
use super::risk::{assess, sac_risk};
use super::token::{InstallTokenStore, PendingServer};
use rusqlite::Connection;
use serde_json::{Map, Value};
use std::collections::HashSet;

/// 原始配置里要做明文预检的两组键值（环境变量、请求头）。
const SECRET_FIELDS: &[&str] = &["env", "headers"];

pub(super) fn unattended_denied() -> McpError {
    McpError::new(
        LOCAL_MCP_INSTALL_UNATTENDED_DENIED,
        "installing MCP servers is not allowed in unattended mode",
    )
}

pub(super) fn require_thread(thread_id: &str) -> McpResult<()> {
    if thread_id.trim().is_empty() {
        return Err(McpError::config("thread_id is required"));
    }
    Ok(())
}

fn scalar_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(_) | Value::Bool(_) => Some(value.to_string()),
        _ => None,
    }
}

/// 明文密钥预检：值不是变量引用，且名像凭据或值像 `Bearer …` 就拒绝。
/// 只报服务器名与键名，绝不把值写进消息。
pub(super) fn check_plaintext(servers: &Map<String, Value>) -> McpResult<()> {
    let mut hits = Vec::new();
    for (server, config) in servers {
        for field in SECRET_FIELDS {
            let Some(Value::Object(map)) = config.get(*field) else {
                continue;
            };
            for (key, value) in map {
                let Some(text) = scalar_text(value) else {
                    continue;
                };
                let plain = !text.trim().is_empty() && !is_reference(&text);
                if plain && (is_credential_name(key) || is_secret_value(&text)) {
                    hits.push(format!("{server}.{field}.{key}"));
                }
            }
        }
    }
    if hits.is_empty() {
        return Ok(());
    }
    Err(McpError::new(
        LOCAL_MCP_INSTALL_SECRET_PLAINTEXT,
        format!(
            "plaintext secrets are not accepted; use ${{secret:…}} or ${{env:…}} references: {}",
            hits.join(MESSAGE_SEPARATOR)
        ),
    ))
}

/// 当前账号作用域已占用的服务器名（改名去重用）。
pub(super) fn account_names(conn: &Connection) -> McpResult<HashSet<String>> {
    Ok(store::list(conn)?
        .into_iter()
        .filter(|record| record.draft.scope == SCOPE_ACCOUNT)
        .map(|record| record.draft.name)
        .collect())
}

/// 企业策略关闭本地 MCP 或不允许用户自加服务器时，安装一律拒绝。
pub(super) fn check_policy(conn: &Connection) -> McpResult<()> {
    let policy = policy::load(conn)?;
    if policy.enabled && policy.allow_user_servers {
        return Ok(());
    }
    Err(McpError::new(
        LOCAL_MCP_POLICY_BLOCKED,
        "adding MCP servers is blocked by organization policy",
    ))
}

/// 单条解析结果的安装前校验：不许有被搬走的明文、只收本地 stdio、通过保存校验。
fn check_item(parsed: &ParsedItem) -> McpResult<()> {
    let item = &parsed.item;
    if !parsed.secrets.is_empty() {
        return Err(McpError::new(
            LOCAL_MCP_INSTALL_SECRET_PLAINTEXT,
            format!(
                "`{}`: plaintext values would be moved into the keyring: {}",
                item.name,
                item.secret_keys.join(MESSAGE_SEPARATOR)
            ),
        ));
    }
    if item.draft.transport != TRANSPORT_STDIO {
        return Err(McpError::new(
            LOCAL_MCP_TRANSPORT_UNSUPPORTED,
            format!("`{}`: only local stdio servers can be installed", item.name),
        ));
    }
    validate_draft(&item.draft)
        .map_err(|e| McpError::new(e.code, format!("`{}`: {}", item.name, e.message)))
}

fn to_view(pending: &PendingServer) -> PreviewServer {
    let draft = &pending.draft;
    let command = draft.command.clone().unwrap_or_default();
    PreviewServer {
        risk: assess(&command, &draft.env)
            .into_iter()
            .chain(sac_risk(&command, crate::sac::current()))
            .map(str::to_owned)
            .collect(),
        name: draft.name.clone(),
        command,
        args: draft.args.clone(),
        env_names: draft.env.keys().cloned().collect(),
    }
}

/// 测试用入口：空搜索环境（指纹与本机 PATH 无关），其余同 [`preview_with`]。
#[cfg(test)]
pub fn preview(
    conn: &Connection,
    tokens: &InstallTokenStore,
    request: &InstallPreviewRequest,
) -> McpResult<(String, Vec<PreviewServer>)> {
    preview_with(conn, tokens, request, &SearchPath::default())
}

/// 预览主体：成功返回 (票据, 服务器视图)。指纹按 MCP 搜索环境算，与确认卡、启动一致。
pub fn preview_with(
    conn: &Connection,
    tokens: &InstallTokenStore,
    request: &InstallPreviewRequest,
    search: &SearchPath,
) -> McpResult<(String, Vec<PreviewServer>)> {
    if request.unattended.is_some() {
        return Err(unattended_denied());
    }
    require_thread(&request.thread_id)?;
    if request.mcp_servers.is_empty() {
        return Err(McpError::config(
            "mcp_servers must contain at least one server",
        ));
    }
    check_forbidden(&request.mcp_servers)?;
    check_plaintext(&request.mcp_servers)?;
    check_policy(conn)?;
    let mut root = Map::new();
    root.insert(
        IMPORT_KEY_MCP_SERVERS.to_owned(),
        Value::Object(request.mcp_servers.clone()),
    );
    let parsed = parse_import(&Value::Object(root).to_string(), &account_names(conn)?);
    if !parsed.errors.is_empty() {
        return Err(McpError::config(parsed.errors.join(MESSAGE_SEPARATOR)));
    }
    let mut pending = Vec::with_capacity(parsed.items.len());
    for parsed_item in &parsed.items {
        // 先剥再校验：剥掉的字段（如未开放的 tier）不该让安装失败，落库值一律为默认。
        let mut item = parsed_item.clone();
        strip_agent_overrides(&mut item.item.draft);
        check_item(&item)?;
        let draft = item.item.draft;
        let fingerprint = fingerprint_for(&draft, search);
        pending.push(PendingServer { draft, fingerprint });
    }
    let views: Vec<PreviewServer> = pending.iter().map(to_view).collect();
    // 宿主风险码在预览时冻结（并集、去重），审批核验不信任 sidecar 回传。
    let mut risk: Vec<String> = views.iter().flat_map(|view| view.risk.clone()).collect();
    risk.sort_unstable();
    risk.dedup();
    let token = tokens.issue_with_risk(&request.thread_id, pending, risk);
    Ok((token, views))
}
