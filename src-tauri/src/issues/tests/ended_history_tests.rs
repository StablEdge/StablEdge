//! 「结束」历史的正文：本人结束带备注时记 `<outcome>\n<备注>`，无备注只记 outcome；停止不重复记原因。

use super::fixtures::*;
use crate::issues::constants::{history_kind as hk, ENDED_NOTE_SEPARATOR};
use crate::issues::model::Outcome;
use crate::issues::{lifecycle, rows};

fn ended_texts(conn: &rusqlite::Connection, id: &str) -> Vec<String> {
    rows::history(conn, id)
        .unwrap()
        .into_iter()
        .filter(|h| h.kind == hk::ENDED)
        .map(|h| h.text)
        .collect()
}

#[test]
fn close_with_note_keeps_outcome_and_note_in_history() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    let done = lifecycle::close(
        &mut conn,
        &issue.id,
        Outcome::Completed,
        " 自测：标记完成 ",
        NOW,
    )
    .unwrap();
    assert_eq!(done.end_reason.as_deref(), Some("自测：标记完成"));
    assert_eq!(
        ended_texts(&conn, &issue.id),
        vec![format!("completed{ENDED_NOTE_SEPARATOR}自测：标记完成")]
    );
}

#[test]
fn close_without_note_records_outcome_only() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    lifecycle::close(&mut conn, &issue.id, Outcome::Dropped, "  ", NOW).unwrap();
    assert_eq!(ended_texts(&conn, &issue.id), vec!["dropped".to_owned()]);
}

#[test]
fn stop_reason_is_not_duplicated_into_ended_history() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    lifecycle::stop(&mut conn, &issue.id, "不做了", NOW).unwrap();
    assert_eq!(ended_texts(&conn, &issue.id), vec!["cancelled".to_owned()]);
}
