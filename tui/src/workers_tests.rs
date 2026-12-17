//! 子代理卡片：显示名、历史段回放（两种形态都跑）。

use std::sync::mpsc;

use serde_json::json;

use super::*;
use crate::bridge::Fallback;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

#[test]
fn worker_names_prefer_agent_name() {
    let frame = json!({"agent_name": "写手", "name": "old"});
    assert_eq!(worker_name(&frame), "写手");
    assert_eq!(worker_name(&json!({"name": "旧帧"})), "旧帧");
}

#[test]
fn worker_group_segments_replay_as_spawn_and_done_frames() {
    let segment = json!({
        "seg_type": SEG_WORKER_GROUP,
        "worker_group": {"workers": [
            {"id": "w1", "title": "研究员", "task": "查资料", "status": "done",
             "answer": "好了", "instanceId": "subagent-1", "asksLead": true},
            {"id": "w2", "title": "写手", "task": "写稿", "status": "running", "instanceId": "subagent-2"},
            {"id": "", "title": "坏行"}
        ], "allDone": false}
    });
    let frames_out = worker_frames(&segment);
    let kinds: Vec<&str> = frames_out
        .iter()
        .map(|f| f["type"].as_str().unwrap_or_default())
        .collect();
    assert_eq!(
        kinds,
        [
            frames::WORKER_SPAWNED,
            frames::WORKER_DONE,
            frames::WORKER_SPAWNED
        ]
    );
    assert_eq!(frames_out[0]["agent_name"], "研究员");
    assert_eq!(frames_out[1]["success"], true);
    assert_eq!(frames_out[1]["asks_lead"], true);
    assert!(worker_frames(&json!({"seg_type": SEG_WORKER_GROUP})).is_empty());
}

#[test]
fn replayed_subagents_show_up_as_cards() {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.replay_workers(&json!({"worker_group": {"workers": [
        {"id": "w1", "title": "研究员", "task": "查资料", "status": "done", "instanceId": "subagent-1"}
    ]}}));
    assert!(matches!(
        app.transcript.blocks.as_slice(),
        [Block::Subagent {
            outcome: Some((true, _)),
            ..
        }]
    ));
}
