//! 角色与团队的校验规则，以及给界面的上限。规则只在宿主这一处判定。

use super::codes::*;
use super::constants::*;
use super::model::*;
use std::collections::HashSet;

pub fn team_policy() -> TeamPolicy {
    TeamPolicy {
        max_people: TEAM_MAX_PEOPLE as u32,
        max_members: TEAM_MAX_MEMBERS as u32,
        min_members: TEAM_MIN_MEMBERS as u32,
        name_max_chars: NAME_MAX_CHARS as u32,
        description_max_chars: DESCRIPTION_MAX_CHARS as u32,
        role_prompt_max_chars: ROLE_PROMPT_MAX_CHARS as u32,
        budget_tokens_min: BUDGET_TOKENS_MIN,
        budget_tokens_max: BUDGET_TOKENS_MAX,
        capability_tools: TeamCapability::ALL
            .into_iter()
            .map(|capability| TeamCapabilityTools {
                capability,
                tools: allowed_tools(capability).map(str::to_owned).collect(),
            })
            .collect(),
    }
}

pub fn allowed_tools(capability: TeamCapability) -> impl Iterator<Item = &'static str> {
    let extra: &[&str] = match capability {
        TeamCapability::Readonly => &[],
        TeamCapability::Operable => OPERABLE_EXTRA_TOOLS,
    };
    READONLY_TOOLS.iter().chain(extra).copied()
}

fn required_name(label: &str, raw: &str) -> Result<String, TeamError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(TeamError::new(
            TEAM_NAME_REQUIRED,
            format!("{label}不能为空"),
        ));
    }
    within(label, name, NAME_MAX_CHARS)?;
    Ok(name.to_owned())
}

fn within(label: &str, value: &str, max_chars: usize) -> Result<(), TeamError> {
    let count = value.chars().count();
    if count > max_chars {
        return Err(TeamError::new(
            TEAM_TEXT_TOO_LONG,
            format!("{label}过长（{count} 字，上限 {max_chars}）"),
        ));
    }
    Ok(())
}

pub fn check_id(label: &str, id: &str) -> Result<(), TeamError> {
    if id.is_empty() || id.len() > ID_MAX_CHARS {
        return Err(TeamError::new(TEAM_INVALID_INPUT, format!("{label}无效")));
    }
    Ok(())
}

/// 校验并规整一份角色输入：名称去首尾空白，工具去重并保持原顺序。
pub fn normalize_role(input: TeamRoleInput) -> Result<TeamRoleInput, TeamError> {
    if let Some(id) = &input.id {
        check_id("角色标识", id)?;
    }
    let name = required_name("角色名", &input.name)?;
    let description = input.description.trim().to_owned();
    within("角色描述", &description, DESCRIPTION_MAX_CHARS)?;
    within("角色提示词", &input.role_prompt, ROLE_PROMPT_MAX_CHARS)?;
    let model = input
        .model
        .map(|model| model.trim().to_owned())
        .filter(|model| !model.is_empty());
    if let Some(model) = &model {
        within("模型", model, MODEL_KEY_MAX_CHARS)?;
    }
    let allowed: HashSet<&str> = allowed_tools(input.capability).collect();
    let mut seen = HashSet::new();
    let mut tools = Vec::new();
    for tool in input.tools {
        if !allowed.contains(tool.as_str()) {
            return Err(TeamError::new(
                TEAM_TOOL_NOT_ALLOWED,
                format!(
                    "工具 {tool} 不在{}档位允许的范围内",
                    input.capability.as_str()
                ),
            ));
        }
        if seen.insert(tool.clone()) {
            tools.push(tool);
        }
    }
    let look = &input.appearance;
    for part in [&look.shape, &look.color, &look.eyes, &look.mouth] {
        if part.is_empty() || part.chars().count() > APPEARANCE_PART_MAX_CHARS {
            return Err(TeamError::new(TEAM_INVALID_INPUT, "角色外观部件无效"));
        }
    }
    Ok(TeamRoleInput {
        name,
        description,
        model,
        tools,
        ..input
    })
}

/// 校验团队的结构（不查库）：人数、负责人不在成员里、成员不重复、预算范围。
pub fn normalize_team(input: TeamInput) -> Result<TeamInput, TeamError> {
    if let Some(id) = &input.id {
        check_id("团队标识", id)?;
    }
    let name = required_name("团队名", &input.name)?;
    let description = input.description.trim().to_owned();
    within("团队描述", &description, DESCRIPTION_MAX_CHARS)?;
    check_id("负责人", &input.lead_role_id)?;
    let members = &input.member_role_ids;
    if members.len() > TEAM_MAX_MEMBERS {
        return Err(TeamError::new(
            TEAM_TOO_LARGE,
            format!("一个团队最多 {TEAM_MAX_PEOPLE} 人（含负责人）"),
        ));
    }
    if members.len() < TEAM_MIN_MEMBERS {
        return Err(TeamError::new(
            TEAM_TOO_SMALL,
            format!("团队至少要有 {TEAM_MIN_MEMBERS} 名成员"),
        ));
    }
    let mut seen = HashSet::new();
    for member in members {
        check_id("成员", member)?;
        if member == &input.lead_role_id {
            return Err(TeamError::new(TEAM_LEAD_IN_MEMBERS, "负责人不能同时是成员"));
        }
        if !seen.insert(member.as_str()) {
            return Err(TeamError::new(TEAM_DUPLICATE_MEMBER, "成员重复"));
        }
    }
    let budget = input.limits.budget_tokens;
    let limited = budget != BUDGET_TOKENS_UNLIMITED;
    if limited && !(BUDGET_TOKENS_MIN..=BUDGET_TOKENS_MAX).contains(&budget) {
        return Err(TeamError::new(
            TEAM_BUDGET_OUT_OF_RANGE,
            format!("预算须在 {BUDGET_TOKENS_MIN} 到 {BUDGET_TOKENS_MAX} 之间，或不限"),
        ));
    }
    Ok(TeamInput {
        name,
        description,
        ..input
    })
}
