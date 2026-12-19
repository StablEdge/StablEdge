use serde_json::{json, Value};

use super::*;

fn seg(seg_type: &str, content: &str) -> Value {
    json!({"segType": seg_type, "content": content})
}

fn at(seq: i64, seg_type: &str, content: &str) -> Value {
    json!({"segType": seg_type, "content": content, "seqNo": seq})
}

fn summary_at(seq: i64, content: &str, metadata: Value) -> Value {
    json!({"segType": "summary", "content": content, "seqNo": seq, "metadata": metadata})
}

fn spoken(history: &[Value]) -> Vec<(&str, &str)> {
    history
        .iter()
        .map(|item| {
            (
                item["role"].as_str().unwrap(),
                item["content"].as_str().unwrap(),
            )
        })
        .collect()
}

#[test]
fn history_keeps_only_spoken_turns_in_order() {
    let segments = vec![
        seg("user", "q1"),
        seg("thinking", "内心戏"),
        seg("tool_call", "shell_execute"),
        seg("assistant_final", "a1"),
        seg("user", "q2"),
    ];
    let history = history_from_segments(&segments, 8, 2000);
    // 思考与工具调用不是"上一轮说过的话"，混进去模型会当成自己的发言。
    assert_eq!(
        spoken(&history),
        vec![("user", "q1"), ("assistant", "a1"), ("user", "q2")]
    );
}

#[test]
fn history_items_take_the_desktop_shape_with_anchor_seq() {
    let segments = vec![at(3, "user", "q"), at(5, "assistant_final", "a")];
    let history = history_from_segments(&segments, 8, 2000);
    assert_eq!(
        history,
        vec![
            json!({"type": "human", "role": "user", "content": "q", "anchor_seq": 3}),
            json!({"type": "ai", "role": "assistant", "content": "a", "anchor_seq": 5}),
        ]
    );
    // 没有序号的段不编锚点：后台压缩不能拿一个不存在的序号当切点。
    assert!(history_from_segments(&[seg("user", "q")], 8, 2000)[0]
        .get("anchor_seq")
        .is_none());
}

#[test]
fn history_caps_items_from_the_tail_and_truncates_each() {
    let mut segments = Vec::new();
    for round in 0..6 {
        segments.push(seg("user", &format!("q{round}")));
        segments.push(seg("assistant_final", &format!("a{round}")));
    }
    let history = history_from_segments(&segments, 4, 2000);
    assert_eq!(history.len(), 4);
    // 留的必须是最近的几轮，而不是最早的。
    assert_eq!(history[0]["content"], "q4");
    assert_eq!(history[3]["content"], "a5");

    let long = vec![seg("assistant_final", &"x".repeat(50))];
    let truncated = history_from_segments(&long, 8, 10);
    assert_eq!(
        truncated[0]["content"].as_str().unwrap().chars().count(),
        10
    );
}

#[test]
fn history_skips_thinking_blocks_and_blank_content() {
    let blocks = json!([
        {"type": "redacted_thinking", "data": "EmwK/+=", "signature": "sig"},
        {"type": "thinking", "thinking": "", "signature": "sig"}
    ])
    .to_string();
    let segments = vec![
        seg("user", "q"),
        seg("thinking_blocks", &blocks),
        seg("user", "   "),
        seg("assistant_final", "a"),
    ];
    let history = history_from_segments(&segments, 8, 2000);
    // 签名块不是发言；空白发言也不该占一条历史。
    assert_eq!(spoken(&history), vec![("user", "q"), ("assistant", "a")]);
}

#[test]
fn a_summary_replaces_everything_it_covers() {
    let segments = vec![
        at(1, "user", "很早的问题"),
        at(2, "assistant_final", "很早的回答"),
        at(3, "user", "q"),
        summary_at(4, "前情", json!({"activeSkills": ["pptx", ""]})),
        at(5, "assistant_final", "a"),
    ];
    let history = history_from_segments(&segments, 8, 10);
    let handoff = format!("{SUMMARY_HANDOFF_PREFIX}前情");
    // 摘要正文不按单条字数截：sidecar 认的是这条消息的全文。
    assert_eq!(
        history[0],
        json!({"type": "human", "role": "user", "content": handoff, "active_skills": ["pptx"]})
    );
    assert_eq!(spoken(&history[1..]), vec![("assistant", "a")]);
}

#[test]
fn a_background_summary_cuts_at_covers_through_and_keeps_the_rest() {
    // 后台换入的摘要落在本轮末尾，但只盖到序号 2：3 和 5 原样保留。
    let segments = vec![
        at(1, "user", "q1"),
        at(2, "assistant_final", "a1"),
        at(3, "user", "q2"),
        at(5, "assistant_final", "a2"),
        summary_at(
            6,
            "前情",
            json!({"coversThroughSeqNo": 2, "attachmentsText": "附件"}),
        ),
    ];
    let history = history_from_segments(&segments, 1, 2000);
    let shape = spoken(&history);
    // 前缀两项不受条数上限影响，上限只裁切点之后的发言。
    assert_eq!(shape[1], ("user", "附件"));
    assert_eq!(&shape[2..], &[("assistant", "a2")]);
    assert!(history[1].get("anchor_seq").is_none());
}

#[test]
fn the_reissued_head_goes_back_where_it_was_compacted() {
    let segments = vec![
        at(1, "user", "q1"),
        summary_at(
            2,
            "前情",
            json!({"reissueHead": "<head/>", "reissueDefinitionState": {"k": 1}}),
        ),
        at(3, "user", "q2"),
    ];
    let history = history_from_segments(&segments, 8, 2000);
    assert_eq!(
        spoken(&history[1..]),
        vec![("user", "<head/>"), ("user", "q2")]
    );
    assert_eq!(history[1]["definition_state"], json!({"k": 1}));
    // 摘要之后没有发言时放末尾。
    let tail = history_from_segments(&segments[..2], 8, 2000);
    assert_eq!(tail.last().unwrap()["content"], "<head/>");
}

#[test]
fn a_cloud_handoff_marker_never_reaches_the_model() {
    // 标记段只供界面渲染「已交给云端」；即使哪天带了文字也不能当成用户发言。
    let marker = |content: &str| {
        json!({"segType": "user", "content": content, "seqNo": 2,
               "metadata": {"cloudHandoffMarker": true, "origin": "cloud", "cloudRunId": "r1"}})
    };
    let segments = vec![
        at(1, "user", "q1"),
        marker(""),
        marker("x"),
        at(3, "assistant_final", "a"),
    ];
    let history = history_from_segments(&segments, 8, 2000);
    assert_eq!(spoken(&history), vec![("user", "q1"), ("assistant", "a")]);
}

#[test]
fn an_empty_summary_is_ignored() {
    let segments = vec![
        at(1, "user", "q1"),
        summary_at(2, "", json!({})),
        at(3, "user", "q2"),
    ];
    let history = history_from_segments(&segments, 8, 2000);
    assert_eq!(spoken(&history), vec![("user", "q1"), ("user", "q2")]);
}

#[test]
fn thread_history_falls_back_to_an_empty_conversation_on_bad_json() {
    let history = ThreadHistory::from_raw("not json", 3, 8, 2000);
    assert!(history.items.is_empty());
    assert_eq!(history.cache_epoch, 3);
}
