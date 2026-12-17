use super::*;

fn end() -> TurnEnd {
    TurnEnd {
        reply: "  做完了  ".into(),
        ..TurnEnd::default()
    }
}

#[test]
fn normal_end_succeeds_with_summary() {
    let verdict = verdict_of(&end()).expect("settles");
    assert_eq!(verdict.outcome, RunOutcome::Succeeded);
    assert_eq!(verdict.summary.as_deref(), Some("做完了"));
    let empty = TurnEnd::default();
    assert_eq!(verdict_of(&empty).expect("settles").summary, None);
}

#[test]
fn abort_wins_over_error() {
    let aborted = TurnEnd {
        aborted: true,
        error: Some("x".into()),
        ..end()
    };
    assert_eq!(
        verdict_of(&aborted),
        Some(Verdict::bare(RunOutcome::Cancelled, None))
    );
}

#[test]
fn error_takes_command_then_stream_code_then_interrupted() {
    let command = TurnEnd {
        command_code: Some("AGENT_NO_MODEL".into()),
        stream_code: Some("STREAM_X".into()),
        error: Some("boom".into()),
        ..end()
    };
    let verdict = verdict_of(&command).expect("settles");
    assert_eq!(verdict.outcome, RunOutcome::Failed);
    assert_eq!(verdict.error_code.as_deref(), Some("AGENT_NO_MODEL"));
    assert_eq!(verdict.summary.as_deref(), Some("做完了"));
    let stream = TurnEnd {
        command_code: None,
        ..command.clone()
    };
    assert_eq!(
        verdict_of(&stream).unwrap().error_code.as_deref(),
        Some("STREAM_X")
    );
    let bare = TurnEnd {
        error: Some("boom".into()),
        ..end()
    };
    assert_eq!(
        verdict_of(&bare).unwrap().error_code.as_deref(),
        Some(THREAD_SCHEDULE_RUN_INTERRUPTED)
    );
}

#[test]
fn blocked_hard_exceptions_need_attention() {
    let blocked = TurnEnd {
        blocked_kinds: vec!["shell".into()],
        ..end()
    };
    let verdict = verdict_of(&blocked).expect("settles");
    assert_eq!(verdict.outcome, RunOutcome::NeedsAttention);
    assert_eq!(verdict.reasons, vec!["shell".to_owned()]);
}

#[test]
fn not_claimed_settles_nothing() {
    let lost = TurnEnd {
        command_code: Some(THREAD_SCHEDULE_RUN_NOT_CLAIMED.into()),
        error: Some("lost".into()),
        ..end()
    };
    assert_eq!(verdict_of(&lost), None);
}

#[test]
fn display_matches_frontend() {
    assert_eq!(
        display_of(" 日报 \n 汇总 ", "写日报", false),
        "⏰ 日报 汇总\n\n写日报"
    );
    assert_eq!(display_of("a  b", "p", true), "⏰ a  b ⏳\n\np");
}
