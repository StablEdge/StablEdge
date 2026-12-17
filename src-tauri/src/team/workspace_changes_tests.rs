use super::codes::*;
use super::conversations::{bind_conversation, unbind_conversation};
use super::runtime::resolve_turn;
use super::runtime_tests::{add_team, conn};
use super::workspace_changes::*;

#[test]
fn changes_need_a_team_conversation_and_list_in_order() {
    let mut conn = conn();
    let (team, _, _) = add_team(&mut conn);
    let err = record_change(&conn, "thread-1", None, Some("ws-a"), 10).unwrap_err();
    assert_eq!(err.code, TEAM_CONVERSATION_NOT_FOUND);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    record_change(&conn, "thread-1", None, Some("ws-a"), 20).unwrap();
    record_change(&conn, "thread-1", Some("ws-a"), Some("ws-b"), 20).unwrap();
    let listed = list_changes(&conn, "thread-1").unwrap();
    let hops: Vec<_> = listed
        .iter()
        .map(|c| (c.from_uuid.as_deref(), c.to_uuid.as_deref()))
        .collect();
    assert_eq!(hops, [(None, Some("ws-a")), (Some("ws-a"), Some("ws-b"))]);
    assert_eq!(change_count(&conn, "thread-1").unwrap(), 2);
}

#[test]
fn lead_hears_about_a_change_once() {
    let mut conn = conn();
    let (team, _, _) = add_team(&mut conn);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    let turn = resolve_turn(&conn, "thread-1", &[]).unwrap();
    assert_eq!((turn.workspace_epoch, turn.workspace_changed), (0, false));
    record_change(&conn, "thread-1", None, Some("ws-a"), 20).unwrap();
    let turn = resolve_turn(&conn, "thread-1", &[]).unwrap();
    assert_eq!((turn.workspace_epoch, turn.workspace_changed), (1, true));
    let turn = resolve_turn(&conn, "thread-1", &[]).unwrap();
    assert_eq!((turn.workspace_epoch, turn.workspace_changed), (1, false));
}

#[test]
fn unbinding_drops_changes_and_seen_epoch() {
    let mut conn = conn();
    let (team, _, _) = add_team(&mut conn);
    bind_conversation(&conn, "thread-1", &team, 10).unwrap();
    record_change(&conn, "thread-1", None, Some("ws-a"), 20).unwrap();
    take_lead_notice(&conn, "thread-1").unwrap();
    assert!(unbind_conversation(&conn, "thread-1").unwrap());
    bind_conversation(&conn, "thread-1", &team, 30).unwrap();
    assert!(list_changes(&conn, "thread-1").unwrap().is_empty());
    assert_eq!(take_lead_notice(&conn, "thread-1").unwrap(), (0, false));
}
