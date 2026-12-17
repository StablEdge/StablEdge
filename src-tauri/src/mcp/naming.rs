//! 服务器名与规范工具名（§7.2、§12.2）。
//!
//! 规范工具名 `mcp__<server>__<tool>` 必须确定性：同一 (server, tool) 永远得到同一名字，
//! 审批规则才不会因重启或工具顺序变化失效。

use super::constants::{
    SERVER_NAME_MAX_CHARS, SERVER_NAME_SUFFIX_MAX, TOOL_NAME_HASH_HEX_CHARS, TOOL_NAME_MAX_CHARS,
    TOOL_NAME_TRUNCATE_CHARS,
};
use super::constants_text::{RESERVED_SERVER_PREFIXES, TOOL_NAME_PREFIX, TOOL_NAME_SEPARATOR};
use std::collections::{HashMap, HashSet};

const NAME_REPLACEMENT: char = '_';
const HASH_SEPARATOR: u8 = 0;

/// `^[a-z0-9][a-z0-9_-]{0,31}$`，且不以保留前缀开头。
pub fn validate_server_name(name: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let first_ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    let rest_ok =
        chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
    if !first_ok || !rest_ok || name.len() > SERVER_NAME_MAX_CHARS {
        return Err(format!(
            "server name `{name}` must match ^[a-z0-9][a-z0-9_-]{{0,{}}}$",
            SERVER_NAME_MAX_CHARS - 1
        ));
    }
    if let Some(prefix) = RESERVED_SERVER_PREFIXES
        .iter()
        .find(|prefix| name.starts_with(**prefix))
    {
        return Err(format!(
            "server name `{name}` uses reserved prefix `{prefix}`"
        ));
    }
    Ok(())
}

/// 把任意导入名规整成合法服务器名；结果为空或撞保留前缀时用 `fallback`。
pub fn normalize_server_name(raw: &str, fallback: &str) -> String {
    let mut out: String = raw
        .trim()
        .chars()
        .map(|c| {
            let c = c.to_ascii_lowercase();
            if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_' {
                c
            } else {
                NAME_REPLACEMENT
            }
        })
        .collect();
    while out.starts_with(['_', '-']) {
        out.remove(0);
    }
    for prefix in RESERVED_SERVER_PREFIXES {
        if out.starts_with(prefix) {
            out = format!("x-{out}");
        }
    }
    out.truncate(SERVER_NAME_MAX_CHARS);
    if validate_server_name(&out).is_err() {
        return fallback.to_owned();
    }
    out
}

/// 在 `taken` 里不冲突的名字：`name`、`name-2`、`name-3`…；用尽返回 `None`。
pub fn unique_server_name(name: &str, taken: &HashSet<String>) -> Option<String> {
    if !taken.contains(name) {
        return Some(name.to_owned());
    }
    (2..=SERVER_NAME_SUFFIX_MAX).find_map(|n| {
        let suffix = format!("-{n}");
        let keep = SERVER_NAME_MAX_CHARS.saturating_sub(suffix.len());
        let base: String = name.chars().take(keep).collect();
        let candidate = format!("{base}{suffix}");
        (!taken.contains(&candidate)).then_some(candidate)
    })
}

fn sanitize_tool_segment(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                NAME_REPLACEMENT
            }
        })
        .collect()
}

fn hashed_name(base: &str, server: &str, tool: &str) -> String {
    let mut bytes = Vec::with_capacity(server.len() + tool.len() + 1);
    bytes.extend_from_slice(server.as_bytes());
    bytes.push(HASH_SEPARATOR);
    bytes.extend_from_slice(tool.as_bytes());
    let digest = super::sha256_hex(&bytes);
    let head: String = base.chars().take(TOOL_NAME_TRUNCATE_CHARS).collect();
    format!("{head}_{}", &digest[..TOOL_NAME_HASH_HEX_CHARS])
}

/// 单个工具的规范名（未考虑同服务器内冲突）。
pub fn canonical_tool_name(server: &str, tool: &str) -> String {
    let base = format!(
        "{TOOL_NAME_PREFIX}{server}{TOOL_NAME_SEPARATOR}{}",
        sanitize_tool_segment(tool)
    );
    if base.len() > TOOL_NAME_MAX_CHARS {
        hashed_name(&base, server, tool)
    } else {
        base
    }
}

/// 一个服务器全部工具的规范名映射 `规范名 → 原始名`。规整后撞名的每一个都改用哈希名，
/// 与出现顺序无关，结果确定。
pub fn canonical_tool_map(server: &str, tools: &[String]) -> HashMap<String, String> {
    let mut groups: HashMap<String, Vec<&String>> = HashMap::new();
    for tool in tools {
        groups
            .entry(canonical_tool_name(server, tool))
            .or_default()
            .push(tool);
    }
    let mut out = HashMap::new();
    for (name, originals) in groups {
        if originals.len() == 1 {
            out.insert(name, originals[0].clone());
            continue;
        }
        for original in originals {
            out.insert(hashed_name(&name, server, original), original.clone());
        }
    }
    out
}

/// 拆规范名 → (server, tool 段)；不是 `mcp__a__b` 形状返回 `None`。
pub fn split_canonical(name: &str) -> Option<(&str, &str)> {
    let rest = name.strip_prefix(TOOL_NAME_PREFIX)?;
    let (server, tool) = rest.split_once(TOOL_NAME_SEPARATOR)?;
    (!server.is_empty() && !tool.is_empty()).then_some((server, tool))
}

#[cfg(test)]
#[path = "naming_tests.rs"]
mod tests;
