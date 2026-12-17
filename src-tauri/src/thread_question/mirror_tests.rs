//! 卡片镜像的库操作：校验、归属、upsert 幂等、清扫与留存（限流与只读护栏在 `mirror_guard_tests.rs`）。

use super::*;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_link::{self, NewLink};
use crate::storage::db::thread_question::{STATUS_DELIVERED, STATUS_VOID};
use crate::thread_question::agent::{self, AskInput};
use crate::thread_question::constants::{
    CARD_KIND_CREDENTIAL, MIRROR_OUTCOME_APPROVED, SUBAGENT_THREAD_PREFIX, VOID_REASON_CARD_TIMEOUT,
};
use crate::thread_question::types::ThreadQuestion;
use tempfile::{tempdir, TempDir};

pub(super) const NOW: i64 = MIRROR_RETENTION_MS + 1_000_000;
pub(super) const TURN: &str = "turn-1";

/// m 是主对话，s 与一个子代理线程挂在它下面；lonely 不在任何组里。
pub(super) fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let subagent = format!("{SUBAGENT_THREAD_PREFIX}w1");
    for id in ["m", "s", "lonely", subagent.as_str()] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1 || ' 标题', '{}', 0, 0, NULL)",
            [id],
        )
        .unwrap();
    }
    for slave in ["s", subagent.as_str()] {
        let link = NewLink {
            slave_thread_id: slave,
            master_thread_id: "m",
            sort_order: 0,
            created_at_ms: 0,
            cross_workspace: false,
        };
        thread_link::upsert(&conn, &link).unwrap();
    }
    (dir, conn)
}

pub(super) fn open(from: &str, card: &str) -> CardMirrorEvent {
    CardMirrorEvent {
        from_thread_id: from.to_owned(),
        card_id: card.to_owned(),
        phase: MIRROR_PHASE_OPEN,
        card_kind: CARD_KIND_CONFIRM.to_owned(),
        source_kind: SOURCE_KIND_AGENT_CONFIRM.to_owned(),
        title: "file_edit".to_owned(),
        summary: "  a.txt  ".to_owned(),
        turn_id: TURN.to_owned(),
        ..CardMirrorEvent::default()
    }
}

fn approved(from: &str, card: &str) -> CardMirrorEvent {
    CardMirrorEvent {
        phase: MIRROR_PHASE_SETTLED,
        outcome: Some(MIRROR_OUTCOME_APPROVED.to_owned()),
        ..open(from, card)
    }
}

fn timed_out(from: &str, card: &str) -> CardMirrorEvent {
    CardMirrorEvent {
        phase: MIRROR_PHASE_SETTLED,
        void_reason: Some(VOID_REASON_CARD_TIMEOUT.to_owned()),
        ..open(from, card)
    }
}

pub(super) fn run(
    conn: &Connection,
    events: Vec<CardMirrorEvent>,
) -> Vec<ThreadQuestionChangedPayload> {
    let jobs: Vec<MirrorJob> = events
        .into_iter()
        .map(|event| MirrorJob::Event(Box::new(event)))
        .collect();
    apply(conn, &jobs, NOW).unwrap()
}

pub(super) fn row(conn: &Connection, card: &str) -> QuestionRow {
    rows::find(conn, "m", card).unwrap().expect("mirror row")
}

fn mirror_count(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM thread_question WHERE card_kind IS NOT NULL",
        [],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn validate_checks_kind_source_phase_and_outcome() {
    assert!(open("s", "c").validate().is_ok());
    assert!(approved("s", "c").validate().is_ok());
    assert!(timed_out("s", "c").validate().is_ok());
    let both = CardMirrorEvent {
        void_reason: Some(VOID_REASON_CARD_TIMEOUT.to_owned()),
        ..approved("s", "c")
    };
    let wrong_source = CardMirrorEvent {
        card_kind: CARD_KIND_CREDENTIAL.to_owned(),
        ..open("s", "c")
    };
    let open_with_outcome = CardMirrorEvent {
        phase: MIRROR_PHASE_OPEN,
        ..approved("s", "c")
    };
    let unknown_outcome = CardMirrorEvent {
        outcome: Some("maybe".to_owned()),
        ..approved("s", "c")
    };
    let bad = [
        open("", "c"),
        open("s", " "),
        CardMirrorEvent {
            card_kind: "toast".to_owned(),
            ..open("s", "c")
        },
        wrong_source,
        open_with_outcome,
        both,
        unknown_outcome,
        CardMirrorEvent {
            phase: MIRROR_PHASE_SETTLED + 1,
            ..open("s", "c")
        },
    ];
    for event in bad {
        let error = event.validate().unwrap_err();
        assert_eq!(error.code, codes::QUESTION_ARGUMENT_INVALID, "{event:?}");
    }
}

#[test]
fn slave_card_lands_under_master_and_settles_with_its_segment() {
    let (_dir, conn) = setup();
    let opened = run(&conn, vec![open("s", "card-a")]);
    assert_eq!(opened.len(), 1);
    assert_eq!(
        (opened[0].master_thread_id.as_str(), opened[0].pending_count),
        ("m", 1)
    );
    let pending = row(&conn, "card-a");
    assert_eq!((pending.no, pending.status.as_str()), (-1, STATUS_PENDING));
    assert_eq!(pending.source_thread_id, "s");
    assert_eq!(pending.answer_to_thread_id, "s");
    assert_eq!(pending.source_excerpt.as_deref(), Some("a.txt"));
    assert_eq!(pending.source_title.as_deref(), Some("s 标题"));
    assert!(pending.body.is_empty() && pending.answer_text.is_none());
    let exposed = ThreadQuestion::from(pending);
    assert_eq!(exposed.via_card_id.as_deref(), Some("card-a"));
    assert_eq!(exposed.card_kind.as_deref(), Some(CARD_KIND_CONFIRM));
    conn.execute(
        "INSERT INTO segment_row (thread_id, ord, seg_id, seq_no, created_at_ms, content_json)
         VALUES ('s', 0, 'seg-a', 12, 0, '{\"metadata\":{\"approvalId\":\"card-a\"}}')",
        [],
    )
    .unwrap();
    let settled = run(&conn, vec![approved("s", "card-a")]);
    assert_eq!(settled[0].pending_count, 0);
    let done = row(&conn, "card-a");
    assert_eq!(done.status, STATUS_DELIVERED);
    assert_eq!(done.answer_option.as_deref(), Some(MIRROR_OUTCOME_APPROVED));
    assert_eq!(done.source_seq_no, Some(12));
    assert_eq!(done.source_message_id.as_deref(), Some("seg-a"));
}

#[test]
fn duplicate_and_late_events_are_idempotent() {
    let (_dir, conn) = setup();
    let first = run(&conn, vec![open("m", "card-a"), open("m", "card-a")]);
    assert_eq!(first[0].question_ids.len(), 1);
    run(&conn, vec![approved("m", "card-a")]);
    // 晚到的 open、重复的结算都不再改动，也不广播。
    assert!(run(&conn, vec![open("m", "card-a"), timed_out("m", "card-a")]).is_empty());
    assert_eq!(row(&conn, "card-a").status, STATUS_DELIVERED);
    // 丢了 open 也能直接建出终态行。
    run(&conn, vec![timed_out("m", "card-b")]);
    let lost = row(&conn, "card-b");
    assert_eq!((lost.no, lost.status.as_str()), (-2, STATUS_VOID));
    assert_eq!(lost.void_reason.as_deref(), Some(VOID_REASON_CARD_TIMEOUT));
    assert_eq!(mirror_count(&conn), 2);
}

#[test]
fn out_of_scope_callers_and_invalid_events_are_dropped() {
    let (_dir, conn) = setup();
    let subagent = format!("{SUBAGENT_THREAD_PREFIX}w1");
    let events = vec![
        open("lonely", "c1"),
        open(&subagent, "c2"),
        open("gone", "c3"),
        open("", "c4"),
    ];
    assert!(run(&conn, events).is_empty());
    assert_eq!(mirror_count(&conn), 0);
}

#[test]
fn turn_end_sweep_voids_only_that_threads_mirrors_and_yields_to_late_outcomes() {
    let (_dir, conn) = setup();
    run(&conn, vec![open("s", "card-a"), open("m", "card-b")]);
    let input = AskInput {
        title: "提问卡".to_owned(),
        body: "正文".to_owned(),
        via_card_id: Some("card-q".to_owned()),
        ..AskInput::default()
    };
    let ask_card = agent::ask(&conn, "s", &input, NOW).unwrap().value;
    let changed = apply(&conn, &[MirrorJob::SweepTurnEnd("s".to_owned())], NOW).unwrap();
    assert_eq!(changed.len(), 1);
    let swept = row(&conn, "card-a");
    assert_eq!(
        (swept.status.as_str(), swept.void_by.as_deref()),
        (STATUS_VOID, Some(VOID_BY_SYSTEM))
    );
    assert_eq!(
        swept.void_reason.as_deref(),
        Some(VOID_REASON_TURN_INTERRUPTED)
    );
    assert_eq!(row(&conn, "card-b").status, STATUS_PENDING);
    let untouched = store::get(&conn, &ask_card.id).unwrap().unwrap();
    assert_eq!(
        (untouched.status.as_str(), untouched.card_kind),
        (STATUS_PENDING, None)
    );
    // sidecar 的结算排在清扫之后到达：以卡片自己的结局为准。
    run(&conn, vec![approved("s", "card-a")]);
    assert_eq!(row(&conn, "card-a").status, STATUS_DELIVERED);
}

#[test]
fn startup_sweep_voids_every_pending_mirror() {
    let (_dir, conn) = setup();
    run(
        &conn,
        vec![
            open("s", "card-a"),
            open("m", "card-b"),
            approved("m", "card-c"),
        ],
    );
    assert_eq!(startup_sweep(&conn, NOW).unwrap(), 2);
    for card in ["card-a", "card-b"] {
        assert_eq!(
            row(&conn, card).void_reason.as_deref(),
            Some(VOID_REASON_TURN_INTERRUPTED)
        );
    }
    assert_eq!(row(&conn, "card-c").status, STATUS_DELIVERED);
    assert_eq!(startup_sweep(&conn, NOW).unwrap(), 0);
}

#[test]
fn retention_keeps_recent_settled_mirrors_and_all_pending_ones() {
    let (_dir, conn) = setup();
    let keep = usize::try_from(MIRROR_SETTLED_KEEP).unwrap();
    let mut events: Vec<CardMirrorEvent> = (1..=keep + 1)
        .map(|i| CardMirrorEvent {
            at_ms: Some(NOW - i64::try_from(i).unwrap()),
            ..approved("m", &format!("recent-{i}"))
        })
        .collect();
    events.push(CardMirrorEvent {
        at_ms: Some(NOW - MIRROR_RETENTION_MS - 1),
        ..approved("m", "ancient")
    });
    events.push(CardMirrorEvent {
        at_ms: Some(1),
        ..open("s", "waiting")
    });
    run(&conn, events);
    apply(&conn, &[MirrorJob::SweepTurnEnd("m".to_owned())], NOW).unwrap();
    let settled: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM thread_question WHERE card_kind IS NOT NULL AND status <> 'pending'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(settled, MIRROR_SETTLED_KEEP);
    assert!(rows::find(&conn, "m", "ancient").unwrap().is_none());
    assert!(rows::find(&conn, "m", &format!("recent-{}", keep + 1))
        .unwrap()
        .is_none());
    assert!(rows::find(&conn, "m", "recent-1").unwrap().is_some());
    assert_eq!(row(&conn, "waiting").status, STATUS_PENDING);
}
