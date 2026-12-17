//! 输入校验：字数上限、优先级范围、关联个数。

use super::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT, ISSUE_TEXT_TOO_LONG};
use super::colleague::constants::URL_LINK_VALUE_MAX_CHARS;
use super::constants::{
    ACCEPTANCE_MAX_CHARS, DESCRIPTION_MAX_CHARS, ID_MAX_CHARS, LINKS_MAX, LINK_VALUE_MAX_CHARS,
    PRIORITY_MAX, PRIORITY_MIN, TITLE_MAX_CHARS,
};
use super::model::{IssueCreateInput, IssueLink, LinkKind};

pub fn text(field: &str, value: &str, max: usize) -> IssueResult<String> {
    let trimmed = value.trim();
    if trimmed.chars().count() > max {
        return Err(IssueError::new(
            ISSUE_TEXT_TOO_LONG,
            format!("{field} 超过 {max} 字"),
        ));
    }
    Ok(trimmed.to_owned())
}

pub fn required(field: &str, value: &str, max: usize) -> IssueResult<String> {
    let value = text(field, value, max)?;
    if value.is_empty() {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("{field} 不能为空"),
        ));
    }
    Ok(value)
}

pub fn id(field: &str, value: &str) -> IssueResult<String> {
    required(field, value, ID_MAX_CHARS)
}

pub fn links(links: &[IssueLink]) -> IssueResult<Vec<IssueLink>> {
    if links.len() > LINKS_MAX {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("关联最多 {LINKS_MAX} 个"),
        ));
    }
    links
        .iter()
        .map(|link| {
            let value = if link.kind == LinkKind::Url {
                https_url(&link.value)?
            } else {
                required("关联", &link.value, LINK_VALUE_MAX_CHARS)?
            };
            Ok(IssueLink {
                kind: link.kind,
                value,
                deleted: false,
            })
        })
        .collect()
}

/// `url` 种类的关联（Q175-D6）：须是带 host 的 https 地址，上限 `URL_LINK_VALUE_MAX_CHARS`。
pub fn https_url(value: &str) -> IssueResult<String> {
    let value = required("链接", value, URL_LINK_VALUE_MAX_CHARS)?;
    let parsed = url::Url::parse(&value)
        .map_err(|_| IssueError::new(ISSUE_INVALID_INPUT, "链接不是有效的网址"))?;
    if parsed.scheme() != "https" || parsed.host_str().is_none_or(str::is_empty) {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            "链接必须是 https 地址",
        ));
    }
    Ok(value)
}

/// 校验并规整新建输入（不含负责人会话与验收人的组合检查，那部分在 `lifecycle::create`）。
pub fn create_input(input: &IssueCreateInput) -> IssueResult<IssueCreateInput> {
    if !(PRIORITY_MIN..=PRIORITY_MAX).contains(&input.priority) {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("优先级须在 {PRIORITY_MIN}～{PRIORITY_MAX}"),
        ));
    }
    let optional_id = |field: &str, value: &Option<String>| -> IssueResult<Option<String>> {
        value
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(|v| id(field, v))
            .transpose()
    };
    Ok(IssueCreateInput {
        title: required("标题", &input.title, TITLE_MAX_CHARS)?,
        description: text("描述", &input.description, DESCRIPTION_MAX_CHARS)?,
        acceptance: text("验收标准", &input.acceptance, ACCEPTANCE_MAX_CHARS)?,
        assignee_thread_id: optional_id("负责会话", &input.assignee_thread_id)?,
        reviewer_thread_id: optional_id("验收会话", &input.reviewer_thread_id)?,
        workspace_uuid: optional_id("项目", &input.workspace_uuid)?,
        links: links(&input.links)?,
        ..input.clone()
    })
}
