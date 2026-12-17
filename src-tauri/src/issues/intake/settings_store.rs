//! 准入设置的读写：存在 `issue_intake_setting` 的一行 JSON。规整与校验见 [`super::settings::normalize`]。

use super::constants::SETTINGS_KEY;
use super::settings::{normalize, IntakeSettings};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT};
use rusqlite::{params, Connection, OptionalExtension};

/// 读设置；没存过取默认（observe、名单为空、来源都关）。存坏了也取默认并记日志，不让轮询崩。
pub fn load(conn: &Connection) -> IssueResult<IntakeSettings> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM issue_intake_setting WHERE key = ?1",
            [SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match raw {
        None => IntakeSettings::default(),
        Some(raw) => serde_json::from_str(&raw).unwrap_or_else(|error| {
            tracing::warn!(%error, "issues intake: 准入设置无法解析，按默认处理");
            IntakeSettings::default()
        }),
    })
}

pub fn save(conn: &Connection, input: &IntakeSettings, now: i64) -> IssueResult<IntakeSettings> {
    let settings = normalize(input)?;
    let raw = serde_json::to_string(&settings)
        .map_err(|e| IssueError::new(ISSUE_INVALID_INPUT, e.to_string()))?;
    conn.execute(
        "INSERT INTO issue_intake_setting (key, value_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
             updated_at = excluded.updated_at",
        params![SETTINGS_KEY, raw, now],
    )?;
    Ok(settings)
}

/// 设置 JSON 里本人 GitHub login 的路径（字段 camelCase，见 `IntakeSettings`）。
const GITHUB_LOGIN_PATH: &str = "$.github.login";

/// 只改设置里的 `github.login` 一个字段（`json_set`，其它字段原样保留）。值相同、设置行不存在
/// 或 JSON 坏了时什么都不做；返回是否改了。不推进任何 revision、不发事件，由调用方决定。
pub fn set_github_login(conn: &Connection, login: &str, now: i64) -> IssueResult<bool> {
    let login = login.trim();
    if login.is_empty() {
        return Ok(false);
    }
    let changed = conn.execute(
        "UPDATE issue_intake_setting
            SET value_json = json_set(value_json, ?1, ?2), updated_at = ?3
          WHERE key = ?4 AND json_valid(value_json)
            AND COALESCE(json_extract(value_json, ?1), '') <> ?2",
        params![GITHUB_LOGIN_PATH, login, now, SETTINGS_KEY],
    )?;
    Ok(changed > 0)
}

#[cfg(test)]
mod tests {
    use super::super::constants::GITHUB_ACCOUNT_KEY_MAX_CHARS;
    use super::super::settings::{normalize, IntakeSettings};
    use super::super::types::IntakeSource;

    #[test]
    fn legacy_json_without_judge_model_follows_agent() {
        let legacy = serde_json::to_value(IntakeSettings::default()).unwrap();
        let mut legacy = legacy.as_object().unwrap().clone();
        legacy.remove("judgeModelKey");
        let parsed: IntakeSettings = serde_json::from_value(legacy.into()).unwrap();
        assert_eq!(parsed.judge_model_key, None);
    }

    #[test]
    fn judge_model_key_round_trips_and_blank_means_follow() {
        let picked = IntakeSettings {
            judge_model_key: Some(" deepseek-v3 ".to_owned()),
            ..IntakeSettings::default()
        };
        let saved = normalize(&picked).unwrap();
        assert_eq!(saved.judge_model_key.as_deref(), Some("deepseek-v3"));
        let raw = serde_json::to_string(&saved).unwrap();
        assert_eq!(serde_json::from_str::<IntakeSettings>(&raw).unwrap(), saved);
        let blank = IntakeSettings {
            judge_model_key: Some("  ".to_owned()),
            ..IntakeSettings::default()
        };
        assert_eq!(normalize(&blank).unwrap().judge_model_key, None);
    }

    #[test]
    fn legacy_json_without_github_account_key_means_unpinned() {
        let legacy = serde_json::to_value(IntakeSettings::default()).unwrap();
        let mut legacy = legacy.as_object().unwrap().clone();
        let github = legacy.get_mut("github").unwrap().as_object_mut().unwrap();
        assert!(github.remove("accountKey").is_some(), "字段名是 camelCase");
        let parsed: IntakeSettings = serde_json::from_value(legacy.into()).unwrap();
        assert_eq!(parsed.github.account_key, "");
    }

    #[test]
    fn github_account_key_is_trimmed_and_length_capped() {
        let mut picked = IntakeSettings::default();
        picked.github.account_key = " github|github.com|me ".to_owned();
        let saved = normalize(&picked).unwrap();
        assert_eq!(saved.github.account_key, "github|github.com|me");
        let raw = serde_json::to_string(&saved).unwrap();
        assert_eq!(serde_json::from_str::<IntakeSettings>(&raw).unwrap(), saved);
        picked.github.account_key = "k".repeat(GITHUB_ACCOUNT_KEY_MAX_CHARS + 1);
        assert!(normalize(&picked).is_err());
    }

    /// 团队指派开关 0.4.6 删了：老数据里是 true 也按关处理；保存时照写 false，老版本仍能解析。
    #[test]
    fn legacy_team_enabled_no_longer_admits_and_saves_false() {
        let mut legacy = serde_json::to_value(IntakeSettings::default()).unwrap();
        legacy["team"] = serde_json::json!({ "enabled": true });
        let parsed: IntakeSettings = serde_json::from_value(legacy.clone()).unwrap();
        assert!(!parsed.source_enabled(IntakeSource::Team));
        let saved = serde_json::to_value(normalize(&parsed).unwrap()).unwrap();
        assert_eq!(saved["team"], serde_json::json!({ "enabled": false }));

        legacy.as_object_mut().unwrap().remove("team");
        let missing: IntakeSettings = serde_json::from_value(legacy).unwrap();
        assert!(!missing.team.enabled);
    }
}
