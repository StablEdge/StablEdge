use serde_json::{json, Value};

use super::super::headless_frames::consume_event;
use super::*;
use crate::commands::storage::merge_turn;

fn run(frames: &[Value]) -> TurnTranscript {
    let mut transcript = TurnTranscript::default();
    for frame in frames {
        consume_event(frame, &mut transcript);
    }
    transcript
}

fn compact(summary: &str, epoch: u64) -> Value {
    json!({
        "type": "compact", "summary_text": summary, "cache_epoch": epoch,
        "tokens_before": 9000, "tokens_after": 1200, "messages_compacted": 14,
        "attachments_text": "附件", "active_skills": ["pptx", "", 3],
        "reissue_head": "<head/>", "reissue_definition_state": {"k": 1},
        "skill_runtime_state": [
            {"skill_name": "pptx", "fingerprint": "f", "loaded_section_ids": ["a"], "last_used_at": 1700000000000_i64},
            {"skill_name": "", "fingerprint": "f", "loaded_section_ids": [], "last_used_at": 1},
        ],
    })
}

fn summaries(transcript: &TurnTranscript) -> Vec<&TurnSegment> {
    transcript
        .segments()
        .iter()
        .filter(|segment| segment.seg_type == SEG_SUMMARY)
        .collect()
}

#[test]
fn a_compact_frame_lands_as_a_desktop_shaped_summary_segment() {
    let transcript = run(&[compact("前情", 3)]);
    let found = summaries(&transcript);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].role, "assistant");
    assert_eq!(found[0].content, "前情");
    assert_eq!(found[0].summary_cut, None, "同步压缩从摘要自己的序号切");
    assert_eq!(
        found[0].metadata,
        Some(json!({
            "tokensBefore": 9000, "tokensAfter": 1200, "messagesCompacted": 14,
            "messagesBefore": 0, "attachmentsText": "附件",
            "skillRuntimeState": [
                {"skill_name": "pptx", "fingerprint": "f", "loaded_section_ids": ["a"], "last_used_at": 1700000000000_i64},
            ],
            "cacheEpoch": 3, "reissueHead": "<head/>", "reissueDefinitionState": {"k": 1},
            "activeSkills": ["pptx"],
        }))
    );
}

#[test]
fn compact_frames_without_text_or_epoch_or_a_repeat_are_not_landed() {
    let transcript = run(&[
        compact("", 3),
        compact("前情", 0),
        compact("前情", 2),
        compact("前情", 2),
    ]);
    // 空正文、缺权威 epoch 不落；同一轮同样正文只落一段。
    assert_eq!(summaries(&transcript).len(), 1);
    assert!(run(&[json!({"type": "compact_started"})]).is_empty());
}

#[test]
fn a_background_summary_keeps_its_cut_anchor() {
    let applied = |anchor: Value, id: &str| {
        let mut frame = compact("后台", 4);
        frame["type"] = json!("compact_applied");
        frame["compaction_id"] = json!(id);
        frame["cut_anchor"] = anchor;
        frame["messages_retained"] = json!(6);
        frame
    };
    let by_seq = run(&[applied(json!({"seq": 7}), "c1")]);
    let summary = summaries(&by_seq)[0];
    assert_eq!(summary.summary_cut, Some(SummaryCut::Through(6)));
    let metadata = summary.metadata.as_ref().unwrap();
    assert_eq!(metadata["background"], true);
    assert_eq!(metadata["messagesRetained"], 6);
    let by_iteration = run(&[applied(json!({"model_iteration_id": "it-2"}), "c2")]);
    assert_eq!(
        summaries(&by_iteration)[0].summary_cut,
        Some(SummaryCut::BeforeIteration("it-2".to_owned()))
    );
    // 缺 compaction_id、切点定位不了：同图形版丢弃。
    assert!(run(&[applied(json!({"seq": 7}), "")]).is_empty());
    assert!(run(&[applied(json!({}), "c3")]).is_empty());
}

#[test]
fn text_splits_by_model_iteration_and_the_cut_resolves_inside_the_turn() {
    let token = |content: &str, iteration: &str| json!({"type": "token", "content": content, "model_iteration_id": iteration});
    let mut applied = compact("后台", 4);
    applied["type"] = json!("compact_applied");
    applied["compaction_id"] = json!("c1");
    applied["cut_anchor"] = json!({"model_iteration_id": "it-2"});
    let transcript = run(&[
        token("先", "it-1"),
        token("说", "it-1"),
        json!({"type": "tool_start", "call_id": "x", "tool": "shell", "input": "{}"}),
        json!({"type": "tool_result", "call_id": "x", "tool": "shell", "output": "ok"}),
        token("再答", "it-2"),
        applied,
    ]);
    let shape: Vec<_> = transcript
        .segments()
        .iter()
        .map(|segment| (segment.seg_type, segment.model_iteration_id.as_deref()))
        .collect();
    assert_eq!(
        shape,
        vec![
            ("assistant_final", Some("it-1")),
            ("tool_call", Some("it-1")),
            ("tool_result", None),
            ("assistant_final", Some("it-2")),
            ("summary", None),
        ]
    );
    // 落库：其余轮次最大序号 10，本轮 it-2 第一段是第 4 段（序号 14），摘要盖到 13。
    let older = json!({"turnId": "turn-user-a", "segType": "user", "content": "问", "seqNo": 10});
    let merged = merge_turn(vec![older], "t", "turn-assistant-x", transcript.segments());
    assert_eq!(merged[4]["modelIterationId"], "it-2");
    assert_eq!(merged[5]["metadata"]["coversThroughSeqNo"], 13);
    assert_eq!(merged[5]["metadata"]["cacheEpoch"], 4);
}
