use super::*;

fn summary(cut: SummaryCut) -> TurnSegment {
    TurnSegment {
        metadata: Some(serde_json::json!({"compaction": true})),
        summary_cut: Some(cut),
        ..TurnSegment::text("summary", "摘要".to_owned())
    }
}

fn in_iteration(seg_type: &'static str, iteration: &str) -> TurnSegment {
    TurnSegment {
        model_iteration_id: Some(iteration.to_owned()),
        ..TurnSegment::text(seg_type, "x".to_owned())
    }
}

#[test]
fn a_summary_cut_inside_this_turn_resolves_to_the_iteration_before_it() {
    // 本轮第 2 段（下标 1）是迭代 it-2 的第一段，序号 base+2，盖到 base+1。
    let segments = [
        in_iteration("assistant_final", "it-1"),
        in_iteration("tool_call", "it-2"),
        in_iteration("assistant_final", "it-2"),
        summary(SummaryCut::BeforeIteration("it-2".to_owned())),
    ];
    let values = turn_values("t", "turn-assistant-x", 10, &segments);
    assert_eq!(values[1]["modelIterationId"], "it-2");
    assert_eq!(values[3]["metadata"][META_COVERS_THROUGH_SEQ_NO], 11);
    // 原有的 metadata 字段不能被切点覆盖掉。
    assert_eq!(values[3]["metadata"]["compaction"], true);
    assert!(values[0].get("metadata").is_none(), "普通段不写切点");
}

#[test]
fn a_summary_cut_whose_iteration_is_gone_keeps_the_whole_turn() {
    // 找不到那次迭代时多留不少留：本轮所有段都在切点之后。
    let segments = [
        in_iteration("assistant_final", "it-1"),
        summary(SummaryCut::BeforeIteration("missing".to_owned())),
    ];
    let values = turn_values("t", "turn-assistant-x", 4, &segments);
    assert_eq!(values[1]["metadata"][META_COVERS_THROUGH_SEQ_NO], 4);
    let earlier = turn_values(
        "t",
        "turn-assistant-x",
        4,
        &[summary(SummaryCut::Through(2))],
    );
    assert_eq!(earlier[0]["metadata"][META_COVERS_THROUGH_SEQ_NO], 2);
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
