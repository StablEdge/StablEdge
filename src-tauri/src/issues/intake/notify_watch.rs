//! 外部任务的提醒名单（Q332，即 Q323 甲）：只管「提醒不提醒」，不管准入与权限。
//!
//! - 名单全局一份（Q3=A），存在准入设置 JSON 的 `notifyWatch` 里（`serde(default)`，旧数据按空，不迁移）；
//! - 按来源 + 数字 id 匹配（GitHub `user.id`，改名不变），login 只用于显示，不参与匹配；
//! - 只对 `actor_trust = external` 的单生效（Q5=A）：内部人员的单永远不折叠；
//! - 名单为空时外部单全部折叠（Q2=A）；只有 login、没有数字 id 的外部单一律折叠。
//!
//! 与准入白名单 `allowlist` 无关：`public_gate` 用 allowlist 判断是不是内部人员，这里不读也不写它；
//! 也不碰 `actor_trust`、`cap_tier`、接单、同步与回写。这里只有纯判定与规整，不碰数据库。

use super::constants::LIST_MAX_ITEMS;
use super::public_constants::ACTOR_KEY_ID_PREFIX;
use super::public_types::ActorTrust;
use super::types::IntakeSource;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT};
use serde::{Deserialize, Serialize};

/// 提醒名单里的一个人。只由宿主从待接入记录的 `actor_trust` 事件里取 id 写入，前端传不进 id。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NotifyWatchEntry {
    pub source: IntakeSource,
    /// 来源里的数字 id，按字符串存（免得超出 JS 安全整数）。
    pub id: String,
    /// 加入时的 login，只用于显示；对方改名后不更新，也不影响匹配。
    #[serde(default)]
    pub login: String,
}

fn is_numeric_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())
}

/// `actor_trust` 事件里的 `actor_key` 是 `id:<数字>` 时取出数字；`login:` 开头或缺失返回 `None`。
pub fn actor_id(actor_key: Option<&str>) -> Option<&str> {
    actor_key?
        .trim()
        .strip_prefix(ACTOR_KEY_ID_PREFIX)
        .map(str::trim)
        .filter(|id| is_numeric_id(id))
}

/// 名单里有没有这个人（来源 + 数字 id）。
pub fn watched(watch: &[NotifyWatchEntry], source: IntakeSource, id: &str) -> bool {
    watch
        .iter()
        .any(|entry| entry.source == source && entry.id == id)
}

/// 这条单要不要折叠（不计角标、不弹通知）。内部人员的单永远不折叠；外部人员的单只有数字 id
/// 在名单里才不折叠。
pub fn quiet(
    trust: ActorTrust,
    source: IntakeSource,
    actor_key: Option<&str>,
    watch: &[NotifyWatchEntry],
) -> bool {
    if trust != ActorTrust::External {
        return false;
    }
    !actor_id(actor_key).is_some_and(|id| watched(watch, source, id))
}

/// 规整：去首尾空白，id 必须是纯数字，按来源 + id 去重（后出现的 login 为准），限条数。
pub fn clean(entries: &[NotifyWatchEntry]) -> IssueResult<Vec<NotifyWatchEntry>> {
    let mut out: Vec<NotifyWatchEntry> = Vec::new();
    for entry in entries {
        let id = entry.id.trim();
        if !is_numeric_id(id) {
            return Err(IssueError::new(
                ISSUE_INVALID_INPUT,
                format!("提醒名单的 id「{id}」必须是数字"),
            ));
        }
        let cleaned = NotifyWatchEntry {
            source: entry.source,
            id: id.to_owned(),
            login: entry.login.trim().to_owned(),
        };
        match out
            .iter_mut()
            .find(|e| e.source == cleaned.source && e.id == cleaned.id)
        {
            Some(existing) => *existing = cleaned,
            None => out.push(cleaned),
        }
    }
    if out.len() > LIST_MAX_ITEMS {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("提醒名单最多 {LIST_MAX_ITEMS} 项"),
        ));
    }
    Ok(out)
}

/// 加入（`on`）或移除一个人；返回名单有没有变。已在名单里再加入时只更新显示用的 login。
pub fn apply(
    watch: &mut Vec<NotifyWatchEntry>,
    source: IntakeSource,
    id: &str,
    login: &str,
    on: bool,
) -> bool {
    let position = watch
        .iter()
        .position(|entry| entry.source == source && entry.id == id);
    match (on, position) {
        (true, Some(index)) if watch[index].login == login => false,
        (true, Some(index)) => {
            watch[index].login = login.to_owned();
            true
        }
        (true, None) => {
            watch.push(NotifyWatchEntry {
                source,
                id: id.to_owned(),
                login: login.to_owned(),
            });
            true
        }
        (false, Some(index)) => {
            watch.remove(index);
            true
        }
        (false, None) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GH: IntakeSource = IntakeSource::Github;

    fn entry(id: &str, login: &str) -> NotifyWatchEntry {
        NotifyWatchEntry {
            source: GH,
            id: id.into(),
            login: login.into(),
        }
    }

    #[test]
    fn member_items_are_never_quiet() {
        assert!(!quiet(ActorTrust::Member, GH, None, &[]));
        assert!(!quiet(ActorTrust::Member, GH, Some("login:bob"), &[]));
    }

    #[test]
    fn external_items_fold_unless_numeric_id_is_watched() {
        let watch = vec![entry("42", "old-login")];
        // 名单为空：全部折叠（Q2=A）。
        assert!(quiet(ActorTrust::External, GH, Some("id:42"), &[]));
        // id 命中：不折叠；对方改了 login 也仍然命中（只看 id）。
        assert!(!quiet(ActorTrust::External, GH, Some("id:42"), &watch));
        // 名单外的 id、只有 login、没有 actor_key：一律折叠，不按 login 匹配。
        assert!(quiet(ActorTrust::External, GH, Some("id:7"), &watch));
        assert!(quiet(
            ActorTrust::External,
            GH,
            Some("login:old-login"),
            &watch
        ));
        assert!(quiet(ActorTrust::External, GH, None, &watch));
        // 来源不同不算命中。
        assert!(quiet(
            ActorTrust::External,
            IntakeSource::Feishu,
            Some("id:42"),
            &watch
        ));
    }

    #[test]
    fn actor_id_only_accepts_numeric_id_keys() {
        assert_eq!(actor_id(Some("id:123")), Some("123"));
        assert_eq!(actor_id(Some(" id: 9 ")), Some("9"));
        assert_eq!(actor_id(Some("id:abc")), None);
        assert_eq!(actor_id(Some("id:")), None);
        assert_eq!(actor_id(Some("login:octocat")), None);
        assert_eq!(actor_id(None), None);
    }

    #[test]
    fn clean_trims_dedupes_and_rejects_non_numeric_ids() {
        let cleaned = clean(&[entry(" 42 ", " a "), entry("42", "b"), entry("7", "c")]).unwrap();
        assert_eq!(cleaned, vec![entry("42", "b"), entry("7", "c")]);
        assert!(clean(&[entry("octocat", "octocat")]).is_err());
        assert!(clean(&[entry("", "x")]).is_err());
        let too_many: Vec<_> = (0..=LIST_MAX_ITEMS)
            .map(|i| entry(&i.to_string(), ""))
            .collect();
        assert!(clean(&too_many).is_err());
    }

    #[test]
    fn apply_adds_updates_and_removes() {
        let mut watch = Vec::new();
        assert!(apply(&mut watch, GH, "42", "a", true));
        assert!(!apply(&mut watch, GH, "42", "a", true));
        assert!(apply(&mut watch, GH, "42", "renamed", true));
        assert_eq!(watch, vec![entry("42", "renamed")]);
        assert!(!apply(&mut watch, GH, "7", "x", false));
        assert!(apply(&mut watch, GH, "42", "", false));
        assert!(watch.is_empty());
    }

    #[test]
    fn legacy_settings_json_without_notify_watch_reads_as_empty() {
        let legacy =
            serde_json::to_value(super::super::settings::IntakeSettings::default()).unwrap();
        let mut legacy = legacy.as_object().unwrap().clone();
        legacy.remove("notifyWatch");
        let parsed: super::super::settings::IntakeSettings =
            serde_json::from_value(legacy.into()).unwrap();
        assert!(parsed.notify_watch.is_empty());
    }
}
