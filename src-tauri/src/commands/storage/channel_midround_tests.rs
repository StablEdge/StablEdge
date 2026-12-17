use serde_json::json;

use super::super::channel_history::history_from_segments;
use super::super::channel_segments::merge_turn;
use super::*;
use crate::commands::agent::generated_midround_delivery::{
    MidRoundDeliveryEvent, MidRoundDeliveryOrigin, SCHEMA_VERSION,
};

const THREAD: &str = "channel-lark-abc";
const ROOT: &str = "turn-assistant-x";

fn delivery(id: &str, content: &str, model_content: &str) -> MidRoundDelivery {
    MidRoundDelivery {
        schema_version: SCHEMA_VERSION,
        r#type: MidRoundDeliveryEvent::MidroundDeliveryApplied,
        delivery_id: id.to_owned(),
        system_origin: MidRoundDeliveryOrigin::SubagentResults,
        content: content.to_owned(),
        model_content: model_content.to_owned(),
        worker_ids: vec!["w1".to_owned()],
        peer_messages: Vec::new(),
    }
}

fn text(seg_type: &'static str, content: &str) -> TurnSegment {
    TurnSegment::text(seg_type, content.to_owned())
}

#[test]
fn delivery_segment_matches_the_frontend_metadata_shape() {
    let segment = delivery_segment(&delivery("d1", "展示原文", "<foot>模型全文</foot>"));
    assert_eq!(segment.seg_type, "user");
    assert_eq!(segment.role, "user");
    assert_eq!(segment.content, "展示原文");
    assert_eq!(
        segment.metadata,
        Some(json!({
            "systemOrigin": "subagent_results",
            "midRoundDelivery": { "delivery_id": "d1", "worker_ids": ["w1"] },
            "modelContent": "<foot>模型全文</foot>",
        }))
    );
}

#[test]
fn delivery_segment_omits_model_content_when_it_equals_content() {
    let segment = delivery_segment(&delivery("d1", "同一段", "同一段"));
    let metadata = segment.metadata.expect("送达段带 metadata");
    // 与前端一致：相同就不写，历史回放时退回 content。
    assert!(metadata.get("modelContent").is_none());
    assert_eq!(metadata["midRoundDelivery"]["delivery_id"], "d1");
}

#[test]
fn delivery_id_of_reads_only_delivery_segments() {
    let segment = delivery_segment(&delivery("d9", "c", "m"));
    assert_eq!(delivery_id_of(&segment), Some("d9"));
    assert_eq!(delivery_id_of(&text("assistant_final", "答")), None);
    let blank = TurnSegment::user(
        "c".to_owned(),
        json!({ "midRoundDelivery": { "delivery_id": "" } }),
    );
    assert_eq!(delivery_id_of(&blank), None);
}

#[test]
fn belongs_to_turn_accepts_root_and_numbered_rounds_only() {
    assert!(belongs_to_turn(ROOT, ROOT));
    assert!(belongs_to_turn(&format!("{ROOT}-steer-1"), ROOT));
    assert!(belongs_to_turn(&format!("{ROOT}-run-12"), ROOT));
    // 只认 root 派生出来的编号回合；别的轮恰好以 root 开头时不能被一并删掉。
    assert!(!belongs_to_turn(&format!("{ROOT}-steer-x"), ROOT));
    assert!(!belongs_to_turn(&format!("{ROOT}-steer-"), ROOT));
    assert!(!belongs_to_turn(&format!("{ROOT}X"), ROOT));
    assert!(!belongs_to_turn(&format!("{ROOT}-run-1a"), ROOT));
    assert!(!belongs_to_turn("turn-assistant-y", ROOT));
}

#[test]
fn turn_ids_split_the_turn_at_each_delivery() {
    let segments = vec![
        text("thinking", "想"),
        text("tool_result", "结果"),
        delivery_segment(&delivery("d1", "c1", "m1")),
        text("assistant_final", "中间"),
        delivery_segment(&delivery("d2", "c2", "m2")),
        text("assistant_final", "结论"),
    ];
    assert_eq!(
        turn_ids(ROOT, &segments),
        vec![
            ROOT.to_owned(),
            ROOT.to_owned(),
            format!("{ROOT}-steer-1"),
            format!("{ROOT}-run-1"),
            format!("{ROOT}-steer-2"),
            format!("{ROOT}-run-2"),
        ]
    );
}

#[test]
fn history_content_prefers_model_content() {
    let with_model = json!({ "content": "展示", "metadata": { "modelContent": "全文" } });
    assert_eq!(history_content(&with_model), Some("全文"));
    let blank_model = json!({ "content": "展示", "metadata": { "modelContent": "  " } });
    assert_eq!(history_content(&blank_model), Some("展示"));
    assert_eq!(
        history_content(&json!({ "content": "只有展示" })),
        Some("只有展示")
    );
    assert_eq!(history_content(&json!({})), None);
}

fn shape(merged: &[serde_json::Value]) -> Vec<(String, String, String, i64)> {
    merged
        .iter()
        .map(|item| {
            (
                item["turnId"].as_str().unwrap().to_owned(),
                item["role"].as_str().unwrap().to_owned(),
                item["content"].as_str().unwrap().to_owned(),
                item["seqNo"].as_i64().unwrap(),
            )
        })
        .collect()
}

#[test]
fn merge_turn_writes_deliveries_as_their_own_user_rounds() {
    let asked = json!({
        "turnId": "turn-user-q", "role": "user", "segType": "user", "content": "问", "seqNo": 1,
    });
    let merged = merge_turn(
        vec![asked],
        THREAD,
        ROOT,
        &[
            text("tool_result", "派出去了"),
            delivery_segment(&delivery("d1", "子任务结论", "<foot>子任务结论</foot>")),
            text("assistant_final", "收到，结论是"),
        ],
    );
    let s = |turn: String, role: &str, content: &str, seq: i64| {
        (turn, role.to_owned(), content.to_owned(), seq)
    };
    assert_eq!(
        shape(&merged),
        vec![
            s("turn-user-q".to_owned(), "user", "问", 1),
            s(ROOT.to_owned(), "assistant", "派出去了", 2),
            s(format!("{ROOT}-steer-1"), "user", "子任务结论", 3),
            s(format!("{ROOT}-run-1"), "assistant", "收到，结论是", 4),
        ]
    );
    // 送达段带上前端渲染「轮中送达」提示条所需的 metadata。
    assert_eq!(
        merged[2]["metadata"]["midRoundDelivery"]["delivery_id"],
        "d1"
    );
    assert_eq!(merged[2]["segType"], "user");
}

#[test]
fn rewriting_a_turn_drops_its_previous_steer_and_run_rounds() {
    let first = merge_turn(
        Vec::new(),
        THREAD,
        ROOT,
        &[
            text("thinking", "想"),
            delivery_segment(&delivery("d1", "c1", "m1")),
            text("assistant_final", "半截"),
        ],
    );
    let other = json!({ "turnId": "turn-assistant-y", "role": "assistant",
        "segType": "assistant_final", "content": "别的轮", "seqNo": 99 });
    let mut existing = first;
    existing.insert(0, other);
    let second = merge_turn(
        existing,
        THREAD,
        ROOT,
        &[
            text("thinking", "想了很久"),
            delivery_segment(&delivery("d1", "c1", "m1")),
            text("assistant_final", "完整结论"),
        ],
    );
    let contents: Vec<_> = second
        .iter()
        .map(|item| item["content"].as_str().unwrap())
        .collect();
    // 上一版的 steer / run 回合整体让位，送达段与回答都只留一份；别的轮原样保留。
    assert_eq!(contents, vec!["别的轮", "想了很久", "c1", "完整结论"]);
    let seqs: Vec<_> = second
        .iter()
        .map(|item| item["seqNo"].as_i64().unwrap())
        .collect();
    assert_eq!(seqs, vec![99, 100, 101, 102]);
}

#[test]
fn history_replays_delivery_full_text_in_order() {
    let asked = json!({ "turnId": "turn-user-q", "role": "user", "segType": "user",
        "content": "问", "seqNo": 1 });
    let merged = merge_turn(
        vec![asked],
        THREAD,
        ROOT,
        &[
            text("assistant_final", "先回一句"),
            delivery_segment(&delivery("d1", "展示原文", "<foot>模型全文</foot>")),
            text("assistant_final", "结论"),
        ],
    );
    let history = history_from_segments(&merged, 8, 2000);
    let spoken: Vec<_> = history
        .iter()
        .map(|item| {
            (
                item["role"].as_str().unwrap(),
                item["content"].as_str().unwrap(),
            )
        })
        .collect();
    // 下一轮的模型要看到它当时看到的全文，且位置在两段回答之间。
    assert_eq!(
        spoken,
        vec![
            ("user", "问"),
            ("assistant", "先回一句"),
            ("user", "<foot>模型全文</foot>"),
            ("assistant", "结论"),
        ]
    );
}
