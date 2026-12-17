use super::*;

fn seg(seg_type: &str, content: &str) -> serde_json::Value {
    serde_json::json!({"segType": seg_type, "content": content})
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
    let spoken: Vec<_> = history
        .iter()
        .map(|item| {
            (
                item["role"].as_str().unwrap(),
                item["content"].as_str().unwrap(),
            )
        })
        .collect();
    // 思考与工具调用不是"上一轮说过的话"，混进去模型会当成自己的发言。
    assert_eq!(
        spoken,
        vec![("human", "q1"), ("assistant", "a1"), ("human", "q2")]
    );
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
fn history_skips_thinking_blocks_with_redacted_or_signature_only_blocks() {
    let blocks = serde_json::json!([
        {"type": "redacted_thinking", "data": "EmwK/+=", "signature": "sig"},
        {"type": "thinking", "thinking": "", "signature": "sig"}
    ])
    .to_string();
    let segments = vec![
        seg("user", "q"),
        seg("thinking_blocks", &blocks),
        seg("assistant_final", "a"),
    ];
    let history = history_from_segments(&segments, 8, 2000);
    let contents: Vec<_> = history
        .iter()
        .map(|item| item["content"].as_str().unwrap())
        .collect();
    // 签名块不是发言，也不能被截断后塞进渠道历史。
    assert_eq!(contents, vec!["q", "a"]);
}

#[test]
fn history_skips_blank_content() {
    let segments = vec![seg("user", "   "), seg("assistant_final", "a")];
    let history = history_from_segments(&segments, 8, 2000);
    assert_eq!(history.len(), 1, "空白发言不该占一条历史");
}

#[test]
fn new_thread_id_stays_under_the_same_session_base() {
    let first = "channel-lark-abc123";
    let second = next_thread_id(first);
    assert!(second.starts_with(&format!("{first}--")));
    // 关键不变式：新对话仍以基名开头，`latest_thread(基名)` 才找得到它。
    assert_eq!(thread_base(&second), first);
    // 再新建一次不能退回上一条的基名之外，也不能与它同名。
    let third = next_thread_id(&second);
    assert_eq!(thread_base(&third), first);
    assert_ne!(third, second);
}

#[test]
fn question_and_answer_never_share_a_turn_id() {
    let asked = segment("channel-lark-abc", 1, "user", "user", "问");
    let answered = segment("channel-lark-abc", 2, "assistant", "assistant_final", "答");
    // 共用一个 turn id 时前端会把整轮判成 user turn，回复在库里但渲染不出来。
    assert_ne!(asked["turnId"], answered["turnId"]);
    assert!(asked["turnId"].as_str().unwrap().starts_with("turn-user-"));
    assert!(answered["turnId"]
        .as_str()
        .unwrap()
        .starts_with("turn-assistant-"));
}

#[test]
fn rewriting_a_turn_replaces_it_instead_of_appending_it_again() {
    let asked = segment("channel-lark-abc", 1, "user", "user", "问");
    let turn_id = "turn-assistant-x";
    let first = merge_turn(
        vec![asked.clone()],
        "channel-lark-abc",
        turn_id,
        &[TurnSegment::text("thinking", "想".to_owned())],
    );
    let second = merge_turn(
        first,
        "channel-lark-abc",
        turn_id,
        &[
            TurnSegment::text("thinking", "想了很久".to_owned()),
            TurnSegment::text("assistant_final", "答".to_owned()),
        ],
    );
    let shape: Vec<_> = second
        .iter()
        .map(|item| {
            (
                item["segType"].as_str().unwrap(),
                item["content"].as_str().unwrap(),
                item["seqNo"].as_i64().unwrap(),
            )
        })
        .collect();
    // 同一轮重写不能把上一版留在库里：留下来的话桌面端会看到两段半截的思考。
    assert_eq!(
        shape,
        vec![
            ("user", "问", 1),
            ("thinking", "想了很久", 2),
            ("assistant_final", "答", 3),
        ]
    );
}

#[test]
fn rewriting_one_turn_leaves_earlier_turns_alone() {
    let older = serde_json::json!({
        "turnId": "turn-assistant-old", "segType": "assistant_final",
        "content": "上一轮的回复", "seqNo": 7,
    });
    let merged = merge_turn(
        vec![older],
        "channel-lark-abc",
        "turn-assistant-new",
        &[TurnSegment::text("assistant_final", "这一轮".to_owned())],
    );
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0]["content"], "上一轮的回复");
    // 序号接着最大值往后排，否则新段会插到历史中间去。
    assert_eq!(merged[1]["seqNo"], 8);
}

#[test]
fn thread_base_is_identity_for_the_first_conversation() {
    // 摘要恰好全是数字时也不能被当成序号切掉。
    assert_eq!(thread_base("channel-lark-123456"), "channel-lark-123456");
    assert_eq!(thread_base("thread-1700000000000"), "thread-1700000000000");
}
