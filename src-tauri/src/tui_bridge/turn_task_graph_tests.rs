use serde_json::json;

use super::*;
use crate::task_graph::draft::blank_draft;

fn draft_ids(transcript: &TurnTranscript) -> Vec<Option<&str>> {
    transcript.segments().iter().map(segment_task_id).collect()
}

#[test]
fn a_new_task_adds_a_card_and_rewrites_keep_it_in_place() {
    let mut transcript = TurnTranscript::default();
    let mut first = blank_draft("a");
    apply(&mut transcript, first.clone());
    transcript.push_text("assistant_final", "done");
    first.meta.description = "changed".into();
    apply(&mut transcript, first.clone());
    assert_eq!(
        draft_ids(&transcript),
        vec![Some(first.task_id.as_str()), None]
    );
    let card = transcript.segments()[0]
        .metadata
        .as_ref()
        .expect("card metadata");
    assert_eq!(
        card[META_TASK_DRAFT]["meta"]["description"],
        json!("changed")
    );
}

#[test]
fn an_older_card_moves_to_the_end_when_its_task_comes_back() {
    let mut transcript = TurnTranscript::default();
    let first = blank_draft("a");
    let second = blank_draft("b");
    apply(&mut transcript, first.clone());
    apply(&mut transcript, second.clone());
    apply(&mut transcript, first.clone());
    assert_eq!(
        draft_ids(&transcript),
        vec![Some(second.task_id.as_str()), Some(first.task_id.as_str())]
    );
}

#[test]
fn ordinary_turns_do_not_intercept_frames() {
    let turn = TaskGraphTurn::default();
    let frame = json!({TYPE_FIELD: TASK_GRAPH_OP, FIELD_OPERATION_ID: "op-1"});
    assert!(!turn.intercept(&frame));
}

#[tokio::test]
async fn task_graph_frames_are_taken_and_others_pass() {
    let (ops_tx, mut ops_rx) = mpsc::unbounded_channel();
    let turn = TaskGraphTurn {
        ops: Some(ops_tx),
        updates: None,
    };
    let op = json!({
        TYPE_FIELD: TASK_GRAPH_OP,
        FIELD_OPERATION_ID: "op-1",
        FIELD_OPERATION: "graph_snapshot",
        FIELD_ARGUMENTS: {"node_id": "n1"},
    });
    assert!(turn.intercept(&op));
    assert!(turn.intercept(&json!({TYPE_FIELD: TASK_GRAPH_OP})));
    assert!(!turn.intercept(&json!({TYPE_FIELD: "token"})));
    let taken = ops_rx.recv().await.expect("one operation queued");
    assert_eq!(taken.operation_id, "op-1");
    assert_eq!(taken.operation, "graph_snapshot");
    assert_eq!(taken.arguments.get("node_id"), Some(&json!("n1")));
    assert!(ops_rx.try_recv().is_err());
}
