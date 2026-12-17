use serde_json::json;

use super::*;

fn frame(kind: &str, conversation: &str, device: &str) -> Outgoing {
    Outgoing {
        device: Some(device.to_owned()),
        frame: Frame {
            kind: kind.to_owned(),
            body: json!({"cursor": 1, "conversation_id": conversation}),
        },
    }
}

fn targets(out: &[Outgoing], kind: &str) -> Vec<String> {
    out.iter()
        .filter(|item| item.frame.kind == kind)
        .filter_map(|item| item.device.clone())
        .collect()
}

#[test]
fn paged_devices_skip_whole_windows_of_that_conversation_only() {
    let mut paged = Paged::default();
    paged.open("new", "c");
    paged.open("new", "c");
    let out = vec![
        frame(MESSAGES, "c", "old"),
        frame(MESSAGES, "c", "new"),
        frame(MESSAGES, "d", "new"),
        frame(types::CONVERSATION_APPEND, "c", "new"),
    ];
    let routed = paged.route(out);
    assert_eq!(targets(&routed, MESSAGES), ["old", "new"]);
    assert_eq!(routed[1].frame.body["conversation_id"], "d");
    assert_eq!(targets(&routed, types::CONVERSATION_APPEND), ["new"]);
    paged.close("new", Some("c"));
    assert_eq!(paged.route(vec![frame(MESSAGES, "c", "new")]).len(), 1);
}

#[test]
fn the_last_turn_is_pushed_once_per_change_and_a_new_turn_brings_its_outline_item() {
    let mut paged = Paged::default();
    paged.open("p", "c");
    let mut thread = ThreadInput::default();
    thread.meta.id = "c".to_owned();
    thread.streaming = true;
    thread.segments = vec![
        json!({"id": "u1", "turnId": "t1", "seqNo": 1, "role": "user", "segType": "user", "content": "q1"}),
        json!({"id": "a1", "turnId": "t1", "seqNo": 2, "role": "assistant", "segType": "assistant_final", "content": "a"}),
    ];
    let mut input = BridgeInput {
        online: vec!["p".to_owned()],
        threads: vec![thread],
        ..BridgeInput::default()
    };
    let first = paged.turns(&input);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].frame.body["turn"]["running"], true);
    assert!(first[0].frame.body.get("outline_item").is_none());
    assert!(paged.turns(&input).is_empty());
    input.threads[0].streaming = false;
    let done = paged.turns(&input);
    assert!(done[0].frame.body["turn"].get("running").is_none());
    input.threads[0].segments.push(
        json!({"id": "u2", "turnId": "t2", "seqNo": 3, "role": "user", "segType": "user", "content": "q2"}),
    );
    let next = paged.turns(&input);
    assert_eq!(next[0].frame.body["outline_item"]["id"], "t2");
    assert_eq!(next[0].frame.body["turn"]["messages"][0]["id"], "u2");
}
