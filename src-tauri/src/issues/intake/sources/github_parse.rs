//! GitHub 响应 → [`ExternalTrigger`]。纯函数，单测直接喂 JSON。
//!
//! - issue / PR 本身：assignee 里有我 → 明确指派；正文 @ 我 → 推断。触发时间取 `created_at`
//!   （issue 的 `updated_at` 会被每条新评论推高，用它会让同一 issue 反复入列）；
//! - 评论：正文 @ 我 → 推断；触发时间取评论的 `updated_at`，编辑后是新触发。
//! - 公开仓库（Q308，`open_to_all`）：没指派也没 @ 我的也交给准入（`mentioned_or_dm = false`），
//!   由 `public_gate` 决定收不收；发起人带上数字 id（`user.id`）供限流计数。

use super::constants::{GH_ISSUE_SEPARATOR, GH_MENTION_PREFIX, GH_THREAD_PREFIX, GH_USER_TYPE_BOT};
use super::parse_time_ms;
use crate::issues::intake::types::{ExternalTrigger, IntakeSource, IntakeStrength};
use serde_json::Value;

/// 正文里是否 @ 了 `login`（大小写不敏感，前后不能紧挨用户名字符）。
pub fn mentions(text: &str, login: &str) -> bool {
    let login = login.trim();
    if login.is_empty() {
        return false;
    }
    let lower = text.to_lowercase();
    let needle = format!("{GH_MENTION_PREFIX}{}", login.to_lowercase());
    let is_name_char = |c: char| c.is_ascii_alphanumeric() || c == '-';
    lower.match_indices(&needle).any(|(at, _)| {
        let before_ok = lower[..at]
            .chars()
            .next_back()
            .is_none_or(|c| !is_name_char(c));
        let after_ok = lower[at + needle.len()..]
            .chars()
            .next()
            .is_none_or(|c| !is_name_char(c));
        before_ok && after_ok
    })
}

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn user(value: &Value) -> (String, bool) {
    let user = value.get("user").unwrap_or(&Value::Null);
    (
        str_of(user, "login").to_owned(),
        str_of(user, "type") == GH_USER_TYPE_BOT,
    )
}

/// 发起人的数字 id（`user.id`）；没有时为 `None`。
pub fn user_id(value: &Value) -> Option<String> {
    value
        .get("user")?
        .get("id")?
        .as_i64()
        .map(|id| id.to_string())
}

pub fn thread_id(repo: &str, number: i64) -> String {
    format!("{GH_THREAD_PREFIX}{repo}{GH_ISSUE_SEPARATOR}{number}")
}

/// 回复目标 `owner/repo#n`。
pub fn reply_target(repo: &str, number: i64) -> String {
    format!("{repo}{GH_ISSUE_SEPARATOR}{number}")
}

/// 解析回复目标；格式不对返回 `None`。
pub fn parse_reply_target(target: &str) -> Option<(&str, i64)> {
    let (repo, number) = target.rsplit_once(GH_ISSUE_SEPARATOR)?;
    let number = number.parse().ok()?;
    repo.contains('/').then_some((repo, number))
}

/// issue / PR 列表里的一项。没指派也没 @ 我的返回 `None`（不是给我的，不进准入）。
/// 生产代码只走 [`issue_trigger_with`]；这个旧入口只剩测试在用。
#[cfg(test)]
pub fn issue_trigger(repo: &str, item: &Value, login: &str) -> Option<ExternalTrigger> {
    issue_trigger_with(repo, item, login, false)
}

/// 同 `issue_trigger`；`open_to_all`（公开仓库）时没指派也没 @ 我的也交给准入。
pub fn issue_trigger_with(
    repo: &str,
    item: &Value,
    login: &str,
    open_to_all: bool,
) -> Option<ExternalTrigger> {
    let number = item.get("number")?.as_i64()?;
    let (actor, is_bot) = user(item);
    let assigned = item
        .get("assignees")
        .and_then(Value::as_array)
        .is_some_and(|list| {
            list.iter()
                .any(|a| str_of(a, "login").eq_ignore_ascii_case(login))
        });
    let body = str_of(item, "body");
    let mentioned = mentions(body, login);
    if !assigned && !mentioned && !open_to_all {
        return None;
    }
    Some(ExternalTrigger {
        source: IntakeSource::Github,
        link: str_of(item, "html_url").to_owned(),
        external_thread_id: thread_id(repo, number),
        comment_id: String::new(),
        updated_at: parse_time_ms(str_of(item, "created_at"))?,
        actor,
        actor_id: user_id(item),
        actor_is_bot: is_bot,
        mentioned_or_dm: assigned || mentioned,
        text: body.to_owned(),
        strength_hint: if assigned {
            IntakeStrength::Explicit
        } else {
            IntakeStrength::Inferred
        },
        title: str_of(item, "title").to_owned(),
        reply_to: Some(reply_target(repo, number)),
        trigger_ref: None,
        actor_display: None,
        note: None,
    })
}

/// 评论所属的 issue 号（取 `issue_url` 末段）。
fn issue_number_of_comment(item: &Value) -> Option<i64> {
    str_of(item, "issue_url").rsplit('/').next()?.parse().ok()
}

/// 仓库评论列表里的一项。没 @ 我的返回 `None`。
/// 生产代码只走 [`comment_trigger_with`]；这个旧入口只剩测试在用。
#[cfg(test)]
pub fn comment_trigger(repo: &str, item: &Value, login: &str) -> Option<ExternalTrigger> {
    comment_trigger_with(repo, item, login, false)
}

/// 同 `comment_trigger`；`open_to_all`（公开仓库）时没 @ 我的也交给准入，由 `public_gate`
/// 只收所在 issue 还有待接入的（并进那一行，不另起一行）。
pub fn comment_trigger_with(
    repo: &str,
    item: &Value,
    login: &str,
    open_to_all: bool,
) -> Option<ExternalTrigger> {
    let body = str_of(item, "body");
    let mentioned = mentions(body, login);
    if !mentioned && !open_to_all {
        return None;
    }
    let number = issue_number_of_comment(item)?;
    let (actor, is_bot) = user(item);
    let comment_id = item.get("id")?.as_i64()?.to_string();
    Some(ExternalTrigger {
        source: IntakeSource::Github,
        link: str_of(item, "html_url").to_owned(),
        external_thread_id: thread_id(repo, number),
        comment_id,
        updated_at: parse_time_ms(str_of(item, "updated_at"))?,
        actor,
        actor_id: user_id(item),
        actor_is_bot: is_bot,
        mentioned_or_dm: mentioned,
        text: body.to_owned(),
        strength_hint: IntakeStrength::Inferred,
        title: String::new(),
        reply_to: Some(reply_target(repo, number)),
        trigger_ref: None,
        actor_display: None,
        note: None,
    })
}

/// 单条评论接口（`GET /repos/{repo}/issues/comments/{id}`）里用得到的字段；缺失的为空串。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CommentDetail {
    pub author: String,
    pub body: String,
    /// 评论所属 issue 的 API 地址，调用方用 [`comment_in_issue`] 核对。
    pub issue_url: String,
}

pub fn comment_detail(item: &Value) -> CommentDetail {
    let (author, _) = user(item);
    CommentDetail {
        author,
        body: str_of(item, "body").to_owned(),
        issue_url: str_of(item, "issue_url").to_owned(),
    }
}

/// 评论的 `issue_url` 是否指向 `repo` 下的第 `number` 号 issue：必须以 `/repos/{repo}/issues/{number}`
/// 结尾（仓库大小写不敏感）。缺失或对不上一律 `false`。
pub fn comment_in_issue(issue_url: &str, repo: &str, number: u64) -> bool {
    let repo = repo.trim();
    if repo.is_empty() {
        return false;
    }
    let Some(head) = issue_url.strip_suffix(&format!("/issues/{number}")) else {
        return false;
    };
    head.to_lowercase()
        .ends_with(&format!("/repos/{}", repo.to_lowercase()))
}

/// 列表项的 `updated_at`（推进游标用）。
pub fn updated_ms(item: &Value) -> Option<i64> {
    parse_time_ms(str_of(item, "updated_at"))
}
