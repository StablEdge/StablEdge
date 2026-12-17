//! 审查遗留 #2：公开仓库外部人员没 @ 我的评论——所在 issue 有待接入时并进那一行（`thread_followup`，
//! 报 Duplicate、不占限流），已是任务时过滤；@ 我的、成员、私有仓库照旧。

use super::fixtures::{db, NOW};
use super::intake_fixtures::{queued_id, save, settings_with, trigger, ALICE};
use super::intake_public_fixtures::*;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::public_constants::EXTERNAL_MAX_PER_ACTOR_REPO;
use crate::issues::intake::public_gate::{actor_key, recent_count};
use crate::issues::intake::store::{self, event_kind};
use crate::issues::intake::types::{
    FilterReason, IntakeAcceptInput, IntakeMode, IntakeOutcome, IntakeState, IntakeStrength,
};
use crate::issues::mandate::Policy;
use rusqlite::Connection;

const ISSUE_NUMBER: i64 = 7;
const CHATTER_IDS: [&str; 3] = ["21", "22", "23"];

fn followup_details(conn: &Connection, intake_id: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(
            "SELECT detail FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2
             ORDER BY rowid",
        )
        .unwrap();
    stmt.query_map(
        rusqlite::params![intake_id, event_kind::THREAD_FOLLOWUP],
        |row| row.get(0),
    )
    .unwrap()
    .collect::<rusqlite::Result<_>>()
    .unwrap()
}

fn row_count(conn: &Connection) -> usize {
    store::list(conn, false).unwrap().len()
}

fn external_issue(conn: &mut Connection) -> String {
    save(conn, &public_settings(IntakeMode::Observe));
    let issue = stranger_issue(ISSUE_NUMBER, STRANGER, Some(STRANGER_ID));
    queued_id(submit_now(conn, issue))
}

#[test]
fn chatter_in_pending_thread_folds_into_one_row_without_quota() {
    let (_dir, mut conn) = db();
    let id = external_issue(&mut conn);
    for comment_id in CHATTER_IDS {
        assert_eq!(
            submit_now(&mut conn, stranger_comment(ISSUE_NUMBER, comment_id)),
            IntakeOutcome::Duplicate {
                intake_id: id.clone()
            }
        );
    }
    assert_eq!(row_count(&conn), 1);
    assert_eq!(
        store::count_events(&conn, &id, event_kind::THREAD_FOLLOWUP).unwrap(),
        3
    );
    // detail 只有 comment_id，不存正文。
    assert_eq!(followup_details(&conn, &id), CHATTER_IDS.to_vec());
    // 同一条评论再来一次：不重复记事件。
    let again = stranger_comment(ISSUE_NUMBER, CHATTER_IDS[0]);
    assert!(matches!(
        submit_now(&mut conn, again.clone()),
        IntakeOutcome::Duplicate { .. }
    ));
    assert_eq!(followup_details(&conn, &id).len(), CHATTER_IDS.len());
    // 不占限流名额：只算新开的那一条，同一个人还能再开满名额。
    let key = actor_key(&again);
    assert_eq!(recent_count(&conn, REPO, Some(&key), NOW).unwrap(), 1);
    for n in 1..EXTERNAL_MAX_PER_ACTOR_REPO {
        let t = stranger_issue(ISSUE_NUMBER + 100 + n, STRANGER, Some(STRANGER_ID));
        queued_id(submit_now(&mut conn, t));
    }
}

#[test]
fn chatter_under_accepted_issue_is_filtered_and_not_recorded() {
    let (_dir, mut conn) = db();
    let id = external_issue(&mut conn);
    let input = IntakeAcceptInput::default();
    decide::accept(
        &mut conn,
        &id,
        &input,
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap();
    assert_eq!(
        store::get(&conn, &id).unwrap().item.state,
        IntakeState::Accepted
    );
    assert_eq!(
        filtered(submit_now(&mut conn, stranger_comment(ISSUE_NUMBER, "31"))),
        FilterReason::NotDirected
    );
    assert_eq!(row_count(&conn), 1);
    assert!(followup_details(&conn, &id).is_empty());
}

#[test]
fn mentioned_comment_still_queues_its_own_row() {
    let (_dir, mut conn) = db();
    let id = external_issue(&mut conn);
    let mut mention = stranger_comment(ISSUE_NUMBER, "41");
    mention.mentioned_or_dm = true;
    let own = queued_id(submit_now(&mut conn, mention));
    assert_ne!(own, id);
    assert_eq!(store::pending_count(&conn).unwrap(), 2);
    assert!(followup_details(&conn, &id).is_empty());
}

/// 白名单成员（公开仓库）与私有仓库：没 @ 我的评论照旧 NotDirected，不并进待接入。
#[test]
fn members_and_private_repo_keep_old_rules() {
    for public in [true, false] {
        let (_dir, mut conn) = db();
        let settings = if public {
            public_settings(IntakeMode::Observe)
        } else {
            settings_with(IntakeMode::Observe)
        };
        save(&conn, &settings);
        let directed = trigger(IntakeStrength::Inferred);
        assert_eq!(directed.actor, ALICE);
        let id = queued_id(submit_now(&mut conn, directed.clone()));
        let mut chatter = directed;
        chatter.comment_id = "2".into();
        chatter.mentioned_or_dm = false;
        assert_eq!(
            filtered(submit_now(&mut conn, chatter)),
            FilterReason::NotDirected,
            "public={public}"
        );
        assert_eq!(row_count(&conn), 1);
        assert!(followup_details(&conn, &id).is_empty());
    }
}
