//! 企业策略执行点（§13.2）。P1 没有下发通道：缓存表无记录时按本地默认（全部允许）运行；
//! 缓存里的策略无法解析时**失败即关闭**（视为 `enabled=false`），不回退到全允许。
//!
//! 匹配规则：
//! - `deny` 先判且不可覆盖；
//! - `allow` 未设置 = 全放行；`[]` = 全拒绝；设置后每个服务器都必须命中一条同类条目
//!   （stdio 只看 `command`，远程只看 `url`，沙盒包只看 `package`）；
//! - `command` 按解析后的命令数组逐元素匹配，元素内支持 `*`；首元素同时接受原始命令、
//!   解析后的完整路径、文件名、去扩展名的文件名；
//! - 不支持只按服务器名放行（名称不是安全控制）。

use super::codes::McpResult;
use super::config::fingerprint::normalize_url;
use super::constants_approval::{
    POLICY_CACHE_ID, POLICY_RULE_ALLOW, POLICY_RULE_DENY, POLICY_RULE_DISABLED, POLICY_RULE_REMOTE,
    POLICY_RULE_TIER, POLICY_RULE_USER_SERVERS, POLICY_TOOL_ALLOW, POLICY_TOOL_ASK,
    POLICY_TOOL_BLOCKED, POLICY_WILDCARD,
};
use super::constants_text::{TIERS, TRANSPORT_STDIO};
use super::rules_eval::RuleKind;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

const POLICY_ROOT_KEY: &str = "mcp";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PolicyEntry {
    Command(Vec<String>),
    Url(String),
    Package(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpPolicy {
    pub enabled: bool,
    pub allow_user_servers: bool,
    pub allow_project_servers: bool,
    pub allowed_tiers: Vec<String>,
    pub allow_remote: bool,
    pub allow_persistent_approval: bool,
    pub new_tools_auto_enabled: bool,
    pub allow: Option<Vec<PolicyEntry>>,
    pub deny: Vec<PolicyEntry>,
    pub tool_rules: BTreeMap<String, RuleKind>,
}

impl Default for McpPolicy {
    fn default() -> Self {
        Self {
            enabled: true,
            allow_user_servers: true,
            allow_project_servers: true,
            allowed_tiers: TIERS.iter().map(|tier| (*tier).to_owned()).collect(),
            allow_remote: true,
            allow_persistent_approval: true,
            new_tools_auto_enabled: false,
            allow: None,
            deny: Vec::new(),
            tool_rules: BTreeMap::new(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPolicy {
    enabled: Option<bool>,
    allow_user_servers: Option<bool>,
    allow_project_servers: Option<bool>,
    allowed_tiers: Option<Vec<String>>,
    allow_remote: Option<bool>,
    allow_persistent_approval: Option<bool>,
    new_tools_auto_enabled: Option<bool>,
    allow: Option<Vec<Value>>,
    deny: Option<Vec<Value>>,
    #[serde(default)]
    tool_rules: BTreeMap<String, String>,
}

/// 启动一个 stdio 服务器的待判定事实。
pub struct LaunchFacts<'a> {
    pub transport: &'a str,
    pub tier: &'a str,
    pub command: &'a str,
    pub resolved: Option<&'a Path>,
    pub args: &'a [String],
    pub url: Option<&'a str>,
}

fn parse_entry(value: &Value) -> Result<PolicyEntry, String> {
    let Value::Object(map) = value else {
        return Err("policy entry must be an object".into());
    };
    if map.len() != 1 {
        return Err("policy entry must have exactly one of command / url / package".into());
    }
    let (key, value) = map.iter().next().expect("len checked");
    match (key.as_str(), value) {
        ("command", Value::Array(items)) if !items.is_empty() => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_owned)
                    .ok_or("command items must be strings")
            })
            .collect::<Result<Vec<_>, _>>()
            .map(PolicyEntry::Command)
            .map_err(str::to_owned),
        ("url", Value::String(url)) => Ok(PolicyEntry::Url(url.trim().to_owned())),
        ("package", Value::String(package)) => Ok(PolicyEntry::Package(package.trim().to_owned())),
        _ => Err(format!("policy entry `{key}` has the wrong type")),
    }
}

fn parse_entries(values: &[Value]) -> Result<Vec<PolicyEntry>, String> {
    values.iter().map(parse_entry).collect()
}

fn parse_tool_rule(raw: &str) -> Result<RuleKind, String> {
    match raw {
        POLICY_TOOL_ALLOW => Ok(RuleKind::Allow),
        POLICY_TOOL_ASK => Ok(RuleKind::Ask),
        POLICY_TOOL_BLOCKED => Ok(RuleKind::Deny),
        other => Err(format!("unknown toolRules value `{other}`")),
    }
}

impl McpPolicy {
    /// 接受 `{"mcp": {...}}` 或直接是 `mcp` 段的对象；类型不符整体失败。
    pub fn parse(value: &Value) -> Result<Self, String> {
        let section = value.get(POLICY_ROOT_KEY).unwrap_or(value);
        let raw: RawPolicy = serde_json::from_value(section.clone())
            .map_err(|e| format!("invalid mcp policy: {e}"))?;
        let defaults = Self::default();
        let tool_rules = raw
            .tool_rules
            .iter()
            .map(|(name, kind)| parse_tool_rule(kind).map(|kind| (name.clone(), kind)))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            enabled: raw.enabled.unwrap_or(defaults.enabled),
            allow_user_servers: raw
                .allow_user_servers
                .unwrap_or(defaults.allow_user_servers),
            allow_project_servers: raw
                .allow_project_servers
                .unwrap_or(defaults.allow_project_servers),
            allowed_tiers: raw.allowed_tiers.unwrap_or(defaults.allowed_tiers),
            allow_remote: raw.allow_remote.unwrap_or(defaults.allow_remote),
            allow_persistent_approval: raw
                .allow_persistent_approval
                .unwrap_or(defaults.allow_persistent_approval),
            new_tools_auto_enabled: raw
                .new_tools_auto_enabled
                .unwrap_or(defaults.new_tools_auto_enabled),
            allow: raw.allow.as_deref().map(parse_entries).transpose()?,
            deny: raw
                .deny
                .as_deref()
                .map(parse_entries)
                .transpose()?
                .unwrap_or_default(),
            tool_rules,
        })
    }

    /// 无法解析的缓存策略：只关不开。
    pub fn locked() -> Self {
        Self {
            enabled: false,
            ..Self::default()
        }
    }

    /// 服务器能否运行；不能时返回命中的规则类型（界面显示「被组织策略禁用」+ 类型）。
    pub fn check_server(&self, facts: &LaunchFacts<'_>) -> Result<(), &'static str> {
        if !self.enabled {
            return Err(POLICY_RULE_DISABLED);
        }
        if !self.allow_user_servers {
            return Err(POLICY_RULE_USER_SERVERS);
        }
        if !self.allowed_tiers.iter().any(|tier| tier == facts.tier) {
            return Err(POLICY_RULE_TIER);
        }
        let remote = facts.transport != TRANSPORT_STDIO;
        if remote && !self.allow_remote {
            return Err(POLICY_RULE_REMOTE);
        }
        if self.deny.iter().any(|entry| entry_matches(entry, facts)) {
            return Err(POLICY_RULE_DENY);
        }
        match &self.allow {
            None => Ok(()),
            Some(entries) if entries.iter().any(|entry| entry_matches(entry, facts)) => Ok(()),
            Some(_) => Err(POLICY_RULE_ALLOW),
        }
    }

    /// 策略 `toolRules` 中适用于该规范名的条目：精确名优先，其次 `mcp__<server>__*`，最后 `mcp__*`。
    pub fn tool_rule(&self, canonical: &str, server_name: &str) -> Option<RuleKind> {
        self.tool_rule_hit(canonical, server_name)
            .map(|(kind, _)| kind)
    }

    /// 同 [`Self::tool_rule`]，另给出是否由全局 `mcp__*` 命中（判定时对应 `RuleTarget::All`）。
    pub fn tool_rule_hit(&self, canonical: &str, server_name: &str) -> Option<(RuleKind, bool)> {
        use super::constants_text::{RULE_WILDCARD, TOOL_NAME_PREFIX, TOOL_NAME_SEPARATOR};
        let server_wide =
            format!("{TOOL_NAME_PREFIX}{server_name}{TOOL_NAME_SEPARATOR}{RULE_WILDCARD}");
        let global = format!("{TOOL_NAME_PREFIX}{RULE_WILDCARD}");
        [canonical, server_wide.as_str(), global.as_str()]
            .iter()
            .find_map(|key| {
                self.tool_rules
                    .get(*key)
                    .map(|kind| (*kind, *key == global))
            })
    }
}

fn entry_matches(entry: &PolicyEntry, facts: &LaunchFacts<'_>) -> bool {
    match entry {
        PolicyEntry::Command(pattern) => {
            facts.transport == TRANSPORT_STDIO && command_matches(pattern, facts)
        }
        PolicyEntry::Url(pattern) => facts.url.is_some_and(|url| {
            facts.transport != TRANSPORT_STDIO
                && glob_match(&normalize_url(pattern), &normalize_url(url))
        }),
        // P1 没有沙盒档包，包条目不命中任何服务器。
        PolicyEntry::Package(_) => false,
    }
}

fn command_matches(pattern: &[String], facts: &LaunchFacts<'_>) -> bool {
    if pattern.len() != facts.args.len() + 1 {
        return false;
    }
    let mut heads = vec![facts.command.to_owned()];
    if let Some(path) = facts.resolved {
        heads.push(path.to_string_lossy().into_owned());
        heads.extend(path.file_name().map(|n| n.to_string_lossy().into_owned()));
        heads.extend(path.file_stem().map(|n| n.to_string_lossy().into_owned()));
    }
    heads.iter().any(|head| glob_match(&pattern[0], head))
        && pattern[1..]
            .iter()
            .zip(facts.args)
            .all(|(p, arg)| glob_match(p, arg))
}

/// `*` 匹配任意长度（含空串、含 `/`）；其他字符逐字比较。
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star, mut mark) = (None::<usize>, 0usize);
    while ti < t.len() {
        if pi < p.len() && p[pi] == POLICY_WILDCARD {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|c| *c == POLICY_WILDCARD)
}

/// 读本机缓存的策略；没有记录 = 本地默认（全部允许）。
pub fn load(conn: &Connection) -> McpResult<McpPolicy> {
    let text: Option<String> = conn
        .query_row(
            "SELECT policy_json FROM mcp_policy_cache WHERE id = ?1",
            params![POLICY_CACHE_ID],
            |row| row.get(0),
        )
        .optional()?;
    let Some(text) = text else {
        return Ok(McpPolicy::default());
    };
    let parsed = serde_json::from_str::<Value>(&text)
        .map_err(|e| e.to_string())
        .and_then(|value| McpPolicy::parse(&value));
    Ok(parsed.unwrap_or_else(|error| {
        tracing::warn!(%error, "cached mcp policy is invalid; local mcp locked");
        McpPolicy::locked()
    }))
}

// 写入下发策略的 `store` 等 P2（UB 下发通道）接入时再加；P1 只读缓存。

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
