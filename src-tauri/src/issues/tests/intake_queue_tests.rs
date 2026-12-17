//! 回复副作用队列（退避、N 次后失败、手动重试、回执只追加）、设置校验、来源解析、凭据条目。

use super::fixtures::{db, NOW};
use super::intake_fixtures::*;
use crate::issues::intake::constants::{
    SIDE_EFFECT_BACKOFF_MS, SIDE_EFFECT_CLAIM_LEASE_MS, SIDE_EFFECT_MAX_ATTEMPTS,
};
use crate::issues::intake::decide;
use crate::issues::intake::reply_queue::{self, backoff_ms, receipt, Settlement};
use crate::issues::intake::settings::{self, IntakeSettings};
use crate::issues::intake::sources::github_parse;
use crate::issues::intake::types::{IntakeMode, IntakeStrength, SideEffectState};
use rusqlite::Connection;
use serde_json::json;

fn rejected_effect(conn: &mut Connection) -> String {
    save(conn, &settings_with(IntakeMode::Observe));
    let id = queued_id(submit(conn, false, trigger(IntakeStrength::Inferred)));
    decide::reject(conn, &id, "忙", NOW).unwrap().unwrap()
}

fn fail_once(conn: &mut Connection, at: i64) -> Option<SideEffectState> {
    let claimed = reply_queue::claim_due(conn, at, 16).unwrap();
    let effect = claimed.first()?;
    reply_queue::settle(conn, &effect.claim_id, Settlement::Retry("502".into()), at).unwrap()
}

#[test]
fn backoff_uses_constant_table_and_saturates() {
    assert_eq!(backoff_ms(1), SIDE_EFFECT_BACKOFF_MS[0]);
    assert_eq!(backoff_ms(2), SIDE_EFFECT_BACKOFF_MS[1]);
    assert_eq!(backoff_ms(99), *SIDE_EFFECT_BACKOFF_MS.last().unwrap());
}

#[test]
fn reject_without_reply_channel_enqueues_nothing() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let mut t = trigger(IntakeStrength::Inferred);
    t.reply_to = None;
    let id = queued_id(submit(&mut conn, false, t));
    assert_eq!(decide::reject(&mut conn, &id, "", NOW).unwrap(), None);
}

#[test]
fn fails_only_after_max_attempts_then_manual_retry() {
    let (_dir, mut conn) = db();
    let effect = rejected_effect(&mut conn);
    let mut at = NOW;
    for attempt in 1..SIDE_EFFECT_MAX_ATTEMPTS {
        assert_eq!(
            fail_once(&mut conn, at),
            Some(SideEffectState::Pending),
            "{attempt}"
        );
        assert!(
            reply_queue::claim_due(&mut conn, at + backoff_ms(attempt) - 1, 16)
                .unwrap()
                .is_empty()
        );
        at += backoff_ms(attempt);
    }
    assert_eq!(fail_once(&mut conn, at), Some(SideEffectState::Failed));
    assert!(
        reply_queue::claim_due(&mut conn, at + 10 * backoff_ms(99), 16)
            .unwrap()
            .is_empty()
    );
    let outcomes: Vec<String> = reply_queue::receipts(&conn, &effect)
        .unwrap()
        .into_iter()
        .map(|r| r.outcome)
        .collect();
    let retries = usize::try_from(SIDE_EFFECT_MAX_ATTEMPTS - 1).unwrap();
    assert_eq!(outcomes.first().map(String::as_str), Some(receipt::QUEUED));
    assert_eq!(
        outcomes.iter().filter(|o| *o == receipt::RETRY).count(),
        retries
    );
    assert_eq!(outcomes.last().map(String::as_str), Some(receipt::FAILED));

    reply_queue::retry(&mut conn, &effect, at).unwrap();
    let claimed = reply_queue::claim_due(&mut conn, at, 16).unwrap();
    assert_eq!(claimed.len(), 1);
    let state = reply_queue::settle(&mut conn, &claimed[0].claim_id, Settlement::Sent, at).unwrap();
    assert_eq!(state, Some(SideEffectState::Sent));
    assert!(reply_queue::retry(&mut conn, &effect, at).is_err());
}

#[test]
fn stale_claim_is_reclaimed_and_old_settle_is_ignored() {
    let (_dir, mut conn) = db();
    rejected_effect(&mut conn);
    let first = reply_queue::claim_due(&mut conn, NOW, 16).unwrap();
    assert!(reply_queue::claim_due(&mut conn, NOW + 1, 16)
        .unwrap()
        .is_empty());
    let later = NOW + SIDE_EFFECT_CLAIM_LEASE_MS;
    let second = reply_queue::claim_due(&mut conn, later, 16).unwrap();
    assert_eq!(second.len(), 1);
    let stale =
        reply_queue::settle(&mut conn, &first[0].claim_id, Settlement::Sent, later).unwrap();
    assert_eq!(stale, None);
    let fresh =
        reply_queue::settle(&mut conn, &second[0].claim_id, Settlement::Sent, later).unwrap();
    assert_eq!(fresh, Some(SideEffectState::Sent));
}

#[test]
fn receipts_and_events_are_append_only() {
    let (_dir, mut conn) = db();
    rejected_effect(&mut conn);
    for sql in [
        "UPDATE issue_side_effect_receipt SET outcome = 'x'",
        "DELETE FROM issue_side_effect_receipt",
        "UPDATE issue_intake_event SET kind = 'x'",
        "DELETE FROM issue_intake_event",
    ] {
        assert!(conn.execute(sql, []).is_err(), "{sql}");
    }
}

#[test]
fn settings_default_to_observe_and_validate_entries() {
    let (_dir, conn) = db();
    assert_eq!(settings::load(&conn).unwrap().mode, IntakeMode::Observe);
    let bad = IntakeSettings {
        allowlist: vec!["octocat".into()],
        ..IntakeSettings::default()
    };
    assert!(settings::save(&conn, &bad, NOW).is_err());
    let mut bad_repo = IntakeSettings::default();
    bad_repo.github.repos = vec!["acme".into()];
    assert!(settings::save(&conn, &bad_repo, NOW).is_err());
    let good = IntakeSettings {
        allowlist: vec![" github:octocat ".into(), "github:octocat".into()],
        ..IntakeSettings::default()
    };
    let saved = settings::save(&conn, &good, NOW).unwrap();
    assert_eq!(saved.allowlist, vec!["github:octocat".to_owned()]);
}

#[test]
fn github_parse_assignee_explicit_mention_inferred() {
    assert!(github_parse::mentions("hi @Me-Login.", ME));
    assert!(!github_parse::mentions("hi @me-login2", ME));
    assert!(!github_parse::mentions("mail a@me-login", ME));
    let issue = json!({
        "number": 3, "title": "t", "body": "无 @", "html_url": "u",
        "created_at": "2024-01-01T00:00:00Z", "user": {"login": "bob", "type": "User"},
        "assignees": [{"login": ME}],
    });
    let t = github_parse::issue_trigger("acme/app", &issue, ME).unwrap();
    assert_eq!(t.strength_hint, IntakeStrength::Explicit);
    assert_eq!(t.reply_to.as_deref(), Some("acme/app#3"));
    assert_eq!(t.actor_display, None);
    assert_eq!(t.note, None);
    let not_mine = json!({"number": 4, "body": "", "assignees": [], "user": {}});
    assert!(github_parse::issue_trigger("acme/app", &not_mine, ME).is_none());
    assert_eq!(
        github_parse::parse_reply_target("acme/app#3"),
        Some(("acme/app", 3))
    );
    assert_eq!(github_parse::parse_reply_target("acme#3"), None);
}

#[test]
fn github_parse_comment_in_issue_checks_repo_and_number() {
    let item = json!({
        "body": "b", "user": {"login": "bob"},
        "issue_url": "https://api.github.com/repos/Acme/App/issues/7",
    });
    let d = github_parse::comment_detail(&item);
    assert_eq!((d.author.as_str(), d.body.as_str()), ("bob", "b"));
    let inside = |repo: &str, n: u64| github_parse::comment_in_issue(&d.issue_url, repo, n);
    assert!(inside("acme/app", 7));
    assert!(!inside("acme/app", 8) && !inside("acme/app", 77));
    assert!(!inside("other/app", 7) && !inside("me/app", 7) && !inside("", 7));
    let missing = github_parse::comment_detail(&json!({"body": "b"}));
    assert_eq!(missing.issue_url, "");
    assert!(!github_parse::comment_in_issue("", "acme/app", 7));
}

/// 任务同步保险箱只在团队版（Me 档 `IntakeSecrets` 不带它）。
#[cfg(not(feature = "me"))]
#[test]
fn credentials_share_41_4_github_entry() {
    let secrets = memory_secrets();
    assert_eq!(
        secrets.github_entry(),
        format!("issue-sync|{USER_HASH}|github")
    );
    // 这一条现在只是旧数据的位置：宿主不读它（Q-159），空保险箱里也没有它。
    assert!(secrets
        .secrets
        .read(&secrets.github_entry())
        .unwrap()
        .is_none());
}
