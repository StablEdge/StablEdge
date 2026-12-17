use serde_json::json;

use super::*;

#[test]
fn labels_accept_objects_and_strings() {
    let q = json!({"options": [{"label": "甲"}, "乙"]});
    assert_eq!(option_labels(&q), ["甲", "乙"]);
}

#[test]
fn every_kind_but_text_needs_gui() {
    assert!(needs_gui(&json!({"input_kind": "credential"})));
    assert!(needs_gui(&json!({"input_kind": "share_confirm"})));
    assert!(needs_gui(&json!({"input_kind": "some_future_card"})));
    assert!(!needs_gui(&json!({"input_kind": "text"})));
    assert!(!needs_gui(&json!({"question": "x"})));
}

#[test]
fn each_known_card_is_declined_with_its_own_marker() {
    for (kind, marker) in DECLINE_MARKERS {
        let answer = gui_only_answer(&json!({"id": "q", "input_kind": kind}));
        assert_eq!(answer["question_id"], "q");
        assert_eq!(answer["selected"], json!([marker]), "{kind}");
    }
    let secret = gui_only_answer(&json!({"id": "k", "input_kind": "secret_env_remote_grant"}));
    assert_eq!(secret["selected"], json!(["secret_env_declined"]));
}

#[test]
fn unknown_card_gets_no_marker_only_the_fixed_note() {
    let answer = gui_only_answer(&json!({"id": "q", "input_kind": "some_future_card"}));
    assert_eq!(answer["selected"], json!([]));
    assert_eq!(answer["free_text"], t!("tui:chat.question.guiOnlyAnswer"));
}

/// 宿主声明了 `question.unsupported_marker`：拒绝表里的每一类都改回「处理不了」，不带 free_text。
#[test]
fn every_declined_kind_gets_the_unsupported_marker_with_the_capability() {
    for (kind, _) in DECLINE_MARKERS {
        let answer = preset_for(&json!({"id": "q", "input_kind": kind}), true);
        assert_eq!(answer["question_id"], "q");
        assert_eq!(answer["selected"], json!([UNSUPPORTED_MARKER]), "{kind}");
        assert!(answer.get("free_text").is_none(), "{kind}");
    }
    let future = preset_for(&json!({"id": "f", "input_kind": "some_future_card"}), true);
    assert_eq!(future["selected"], json!([UNSUPPORTED_MARKER]));
}

#[test]
fn without_the_capability_the_decline_table_stays() {
    for (kind, marker) in DECLINE_MARKERS {
        let answer = preset_for(&json!({"id": "q", "input_kind": kind}), false);
        assert_eq!(answer["selected"], json!([marker]), "{kind}");
        assert_eq!(answer["free_text"], t!("tui:chat.question.guiOnlyAnswer"));
    }
}

#[test]
fn rejected_unsupported_answers_fall_back_to_the_decline_table() {
    let questions = vec![
        json!({"id": "a", "input_kind": "share_confirm"}),
        json!({"id": "b", "question": "普通题"}),
        json!({"id": "c", "input_kind": "credential"}),
    ];
    let mut preset = vec![
        Some(preset_for(&questions[0], true)),
        None,
        Some(registered_answer(&questions[2])),
    ];
    assert!(downgrade(&questions, &mut preset));
    assert_eq!(
        preset[0].as_ref().unwrap()["selected"],
        json!(["share_cancelled"])
    );
    assert!(preset[1].is_none());
    // 交给宿主的密钥题占位本来就是拒绝标记，不动。
    assert_eq!(
        preset[2].as_ref().unwrap(),
        &json!({"question_id": "c", "selected": ["credential_declined"], "free_text": ""})
    );
    assert!(!downgrade(&questions, &mut preset));
}

#[test]
fn only_an_explicit_false_counts_as_rejected() {
    assert!(answer_rejected(&json!({"success": false})));
    assert!(!answer_rejected(&json!({"success": true})));
    assert!(!answer_rejected(&json!({})));
}
