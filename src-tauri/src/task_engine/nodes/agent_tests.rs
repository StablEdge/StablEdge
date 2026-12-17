use serde_json::json;

use super::*;

fn config(value: serde_json::Value) -> AgentNodeConfig {
    serde_json::from_value(value).expect("config parses")
}

fn failed_code(error: NodeError) -> Option<String> {
    let NodeError::Failed(text) = error else {
        return None;
    };
    let value = serde_json::to_value(&text).ok()?;
    value.get("code")?.as_str().map(str::to_owned)
}

#[test]
fn model_must_be_explicit_and_available() {
    let available = vec!["m1".to_string(), "m2".to_string()];
    assert_eq!(
        model_key(Some(" m2 "), &available).ok().as_deref(),
        Some("m2")
    );
    for configured in [None, Some(""), Some("auto"), Some("missing")] {
        let error = model_key(configured, &available).expect_err("model is rejected");
        assert_eq!(
            failed_code(error).as_deref(),
            Some(TASK_ENGINE_MODEL_REQUIRED),
            "{configured:?}"
        );
    }
}

#[test]
fn thinking_is_three_state() {
    let off = config(json!({"prompt": "p", "thinking": "off", "reasoningEffort": "high"}));
    assert_eq!(thinking_wire(&off), (Some(false), None));
    let effort = config(json!({"prompt": "p", "thinking": "auto", "reasoningEffort": " high "}));
    assert_eq!(thinking_wire(&effort), (Some(true), Some("high".into())));
    let silent = config(json!({"prompt": "p", "reasoningEffort": " "}));
    assert_eq!(thinking_wire(&silent), (None, None));
}

#[test]
fn thread_id_keeps_only_safe_characters() {
    assert_eq!(thread_id_of("r1", "n1"), "task-r1-n1");
    assert_eq!(thread_id_of("r1", "it/0/n1"), "task-r1-it-0-n1");
}

#[test]
fn tail_counts_utf16_units() {
    assert_eq!(tail_utf16("abcdef", 3), "def");
    assert_eq!(tail_utf16("a😀b", 2), "b");
    assert_eq!(tail_utf16("ab", 5), "ab");
}

#[test]
fn summary_prefers_harness_then_text_tail() {
    let reply = |summary: &str, text: &str| TaskTurnReply {
        text: text.into(),
        summary: summary.into(),
        artifacts: Vec::new(),
    };
    assert_eq!(summary_of(&reply("  done  ", "body")), "done");
    assert_eq!(summary_of(&reply(" ", "  body  ")), "body");
    let long = "x".repeat(SUMMARY_FALLBACK_MAX + 10);
    assert_eq!(summary_of(&reply("", &long)).len(), SUMMARY_FALLBACK_MAX);
}
