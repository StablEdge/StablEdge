use serde_json::json;

use super::super::turn_pages_args::{outline_page, turn_pick, Anchor, OutlineArgs, TurnsArgs};
use super::*;
use crate::commands::storage::thread_user_source::ThreadUserMessageOrigin;

fn starts(seqs: &[i64]) -> Vec<TurnStart> {
    seqs.iter()
        .map(|seq| TurnStart {
            turn_id: format!("t{seq}"),
            seq: *seq,
            at: 0,
            content: String::new(),
            model_key: None,
            origin: ThreadUserMessageOrigin::default(),
        })
        .collect()
}

#[test]
fn turns_args_take_at_most_one_anchor_and_clamp_the_limit() {
    let args = TurnsArgs::parse(&json!({"conversation_id": "c", "limit": 99}), 3).unwrap();
    assert_eq!(args.pick, Anchor::Latest);
    assert_eq!(args.limit, 10);
    let args = TurnsArgs::parse(&json!({"conversation_id": "c", "turn_id": "t4"}), 3).unwrap();
    assert_eq!(args.pick, Anchor::Turn("t4".to_owned()));
    let both = json!({"conversation_id": "c", "before_seq": 3, "after_seq": 1});
    assert_eq!(
        TurnsArgs::parse(&both, 3).unwrap_err().code,
        code::BAD_REQUEST
    );
    let zero = json!({"conversation_id": "c", "limit": 0});
    assert_eq!(
        TurnsArgs::parse(&zero, 3).unwrap_err().code,
        code::BAD_REQUEST
    );
    assert_eq!(
        TurnsArgs::parse(&json!({}), 3).unwrap_err().code,
        code::BAD_REQUEST
    );
    let outline = OutlineArgs::parse(&json!({"conversation_id": "c"}), 20).unwrap();
    assert_eq!(outline.limit, 20);
}

#[test]
fn picks_follow_the_cursor_rules() {
    let all = starts(&[1, 4, 9, 12, 20]);
    assert_eq!(turn_pick(&all, &Anchor::Latest, 3).unwrap().range, 2..5);
    assert_eq!(turn_pick(&all, &Anchor::Before(12), 3).unwrap().range, 0..3);
    assert_eq!(turn_pick(&all, &Anchor::Before(4), 3).unwrap().range, 0..1);
    let after = turn_pick(&all, &Anchor::After(4), 2).unwrap();
    assert_eq!(after.range, 2..4);
    assert!(after.oldest_first);
    assert_eq!(
        turn_pick(&all, &Anchor::Turn("t9".into()), 3)
            .unwrap()
            .range,
        2..3
    );
    assert!(turn_pick(&all, &Anchor::Turn("nope".into()), 3).is_none());
}

#[test]
fn outline_pages_go_backwards_in_ascending_order() {
    let all = starts(&[1, 4, 9, 12, 20]);
    assert_eq!(outline_page(&all, None, 2), (3..5, true));
    assert_eq!(outline_page(&all, Some(12), 2), (1..3, true));
    assert_eq!(outline_page(&all, Some(4), 2), (0..1, false));
    let body = outline(
        &OutlineArgs {
            conversation_id: "c".into(),
            before_seq: None,
            limit: 2,
        },
        &all,
    );
    assert_eq!(body["total"], 5);
    assert_eq!(body["items"][0]["id"], "t12");
    assert_eq!(body["items"][1]["seq"], 20);
    assert!(body["cursor"].as_i64().unwrap() > 0);
}

#[test]
fn the_reply_budget_leaves_room_for_the_summary_and_the_frame() {
    let empty = turns_budget(None);
    assert_eq!(empty, MAX_OUTBOUND_FRAME_BYTES - FRAME_HEADROOM);
    let summary = json!({"id": "c", "title": "x".repeat(10_000)});
    assert_eq!(empty - turns_budget(Some(&summary)), json_size(&summary));
}

/// 第一轮按估算装超了：按超出的量收紧预算重装，直到装得下或重试用完。
#[test]
fn an_oversize_first_turn_is_refitted_within_the_budget() {
    let build = |budget: usize| json!({"text": "y".repeat(budget + 500)});
    let (value, size) = fit_turn(4_000, FIRST_TURN_RETRIES, build);
    assert!(size <= 4_000, "{size}");
    assert_eq!(size, json_size(&value));
    // 不重试（之后的轮）时原样返回，由调用方决定不带。
    let (_, size) = fit_turn(4_000, 0, build);
    assert!(size > 4_000);
}

#[test]
fn segments_are_grouped_by_their_turn() {
    let picked = starts(&[4, 9]);
    let segments = vec![
        json!({"id": "u4", "seqNo": 4}),
        json!({"id": "a5", "seqNo": 5}),
        json!({"id": "u9", "seqNo": 9}),
        json!({"id": "a10", "seqNo": 10}),
    ];
    let groups = split_by_turn(segments, &picked);
    assert_eq!(groups[0].len(), 2);
    assert_eq!(groups[1][1]["id"], "a10");
}
