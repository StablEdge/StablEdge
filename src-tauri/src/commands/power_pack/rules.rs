//! 功力包的纯规则：草稿清洗与校验、成员去重与上限、导入重名改名。
//! 私有包（收件方只读、不能复制和转出）0.4.5 不做（用户 11-18 定），留到 0.4.6 和发布者签名一起做。
//! 不碰数据库与 `AppState`，命令层（`crud` / `transfer`）共用。

use std::collections::HashSet;

use super::codes::{
    DESCRIPTION_MAX_CHARS, ICON_MAX_CHARS, INSTALL_HINT_MAX_CHARS, MEMBER_KINDS, MEMBER_LIMIT,
    NAME_MAX_CHARS, POWER_PACK_INVALID, TARGET_MAX_CHARS, TITLE_MAX_CHARS,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::storage::db::power_pack::PowerPackMember;

/// 包头清洗后的三项：名字、图标（空则 `None`）、说明。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PackHeader {
    pub name: String,
    pub icon: Option<String>,
    pub description: String,
}

fn invalid(detail: impl Into<String>) -> SerializableError {
    SerializableError::new(POWER_PACK_INVALID, detail)
}

fn char_len(value: &str) -> usize {
    value.chars().count()
}

fn clamp_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn has_control(value: &str) -> bool {
    value.chars().any(char::is_control)
}

/// 名字必填、≤ 40 字符、不含控制字符；说明 ≤ 200；图标 ≤ 16（一般是一个 emoji 或图标代号）。
pub(super) fn normalize_header(
    name: &str,
    icon: Option<&str>,
    description: &str,
) -> CommandResult<PackHeader> {
    let name = name.trim();
    if name.is_empty() || char_len(name) > NAME_MAX_CHARS || has_control(name) {
        return Err(invalid(format!(
            "name must be 1-{NAME_MAX_CHARS} chars without control characters"
        )));
    }
    let description = description.trim();
    if char_len(description) > DESCRIPTION_MAX_CHARS {
        return Err(invalid(format!(
            "description exceeds {DESCRIPTION_MAX_CHARS} chars"
        )));
    }
    let icon = icon.map(str::trim).filter(|value| !value.is_empty());
    if icon.is_some_and(|value| char_len(value) > ICON_MAX_CHARS || has_control(value)) {
        return Err(invalid(format!("icon exceeds {ICON_MAX_CHARS} chars")));
    }
    Ok(PackHeader {
        name: name.to_string(),
        icon: icon.map(str::to_string),
        description: description.to_string(),
    })
}

fn normalize_member(member: PowerPackMember) -> CommandResult<PowerPackMember> {
    let kind = member.kind.trim();
    if !MEMBER_KINDS.contains(&kind) {
        return Err(invalid(format!("unknown member kind '{kind}'")));
    }
    let target = member.target.trim();
    if target.is_empty() || char_len(target) > TARGET_MAX_CHARS || has_control(target) {
        return Err(invalid(format!(
            "member target must be 1-{TARGET_MAX_CHARS} chars"
        )));
    }
    let title = clamp_chars(member.title.trim(), TITLE_MAX_CHARS);
    let install_hint = member
        .install_hint
        .filter(|hint| !hint.trim().is_empty() && char_len(hint) <= INSTALL_HINT_MAX_CHARS);
    Ok(PowerPackMember {
        kind: kind.to_string(),
        target: target.to_string(),
        title: if title.is_empty() {
            target.to_string()
        } else {
            title
        },
        install_hint,
    })
}

/// 逐项清洗，按 `kind + target` 去重（保留第一次出现的顺序），去重后仍超过 12 项则拒绝。
pub(super) fn normalize_members(
    members: Vec<PowerPackMember>,
) -> CommandResult<Vec<PowerPackMember>> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(members.len());
    for member in members {
        let member = normalize_member(member)?;
        if seen.insert((member.kind.clone(), member.target.clone())) {
            out.push(member);
        }
    }
    if out.len() > MEMBER_LIMIT {
        return Err(invalid(format!(
            "a pack holds at most {MEMBER_LIMIT} members"
        )));
    }
    Ok(out)
}

/// 导入重名时的候选名：第 n 个是 `名字 (n)`，`n = 1` 是原名；拼上序号超长时先截名字。
pub(super) fn import_name_candidate(name: &str, n: u32) -> String {
    if n <= 1 {
        return name.to_string();
    }
    let suffix = format!(" ({n})");
    let keep = NAME_MAX_CHARS.saturating_sub(char_len(&suffix));
    format!("{}{suffix}", clamp_chars(name, keep))
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
