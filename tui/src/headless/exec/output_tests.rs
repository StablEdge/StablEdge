use serde_json::{json, Value};

use super::*;

fn start() -> Start {
    Start {
        thread_id: "t1".into(),
        stream_id: "s1".into(),
        mode: "agent_lite".into(),
        model: "m".into(),
        profile: Some("read-only".into()),
    }
}

fn tool(ok: bool, output: &str) -> ToolCall {
    ToolCall {
        call_id: "c1".into(),
        name: "read_file".into(),
        input: json!({"path": "a"}),
        output: Some(json!(output)),
        ok,
    }
}

/// 跑一遍：开头、若干更新、按 `result` 收尾；返回 `(stdout, stderr)`。
fn render(
    format: Format,
    verbose: bool,
    live: bool,
    updates: &[Update],
    result: &TurnResult,
) -> (String, String) {
    let (mut out, mut err) = (Vec::new(), Vec::new());
    {
        let mut output = Output::new(format, verbose, live, &mut out, &mut err);
        output.start(start());
        for update in updates {
            output.update(update);
        }
        let outcome = result.outcome.unwrap_or(Outcome::Completed);
        output.end(&End::of(result, outcome, 7));
    }
    (
        String::from_utf8(out).unwrap(),
        String::from_utf8(err).unwrap(),
    )
}

fn lines(text: &str) -> Vec<Value> {
    text.lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn finished(frames: &[Value], end: Value) -> TurnResult {
    let mut result = TurnResult::default();
    for frame in frames {
        result.apply(frame);
    }
    result.finish(&end);
    result
}

#[test]
fn jsonl_emits_stable_events_in_order() {
    let result = finished(
        &[json!({"type": "token", "content": "hi"})],
        json!({"changed": [{"path": "a"}]}),
    );
    let updates = [
        Update::Text("hi".into()),
        Update::Thinking("hm".into()),
        Update::Retract,
        Update::ToolStart(tool(true, "")),
        Update::ToolEnd(tool(true, "done")),
        Update::Todos(vec![]),
        Update::Permission(json!({})),
    ];
    let (out, _) = render(Format::Jsonl, false, false, &updates, &result);
    let events = lines(&out);
    let types: Vec<&str> = events.iter().map(|e| e["type"].as_str().unwrap()).collect();
    assert_eq!(
        types,
        [
            "start",
            "text",
            "thinking",
            "retract",
            "tool_start",
            "tool_end",
            "todo",
            "end"
        ]
    );
    assert_eq!(events[0]["v"], 1);
    assert_eq!(events[0]["profile"], "read-only");
    assert_eq!(events[5]["output"], "done");
    let end = &events[7];
    assert_eq!(end["outcome"], "completed");
    assert_eq!(end["text"], "hi");
    assert_eq!(end["changed"], true);
    assert_eq!(end["duration_ms"], 7);
    assert_eq!(end["code"], Value::Null);
}

#[test]
fn jsonl_tool_output_is_capped() {
    let long = "\u{4e2d}".repeat(TOOL_OUTPUT_LIMIT);
    let (out, _) = render(
        Format::Jsonl,
        false,
        false,
        &[Update::ToolEnd(tool(true, &long))],
        &TurnResult::default(),
    );
    let output = lines(&out)[1]["output"].as_str().unwrap().to_owned();
    assert!(output.len() <= TOOL_OUTPUT_LIMIT);
    assert!(!output.is_empty());
}

#[test]
fn json_is_one_object_with_start_end_and_denied() {
    let result = finished(
        &[
            json!({"type": "tool_result", "tool": "shell", "call_id": "c", "output": "no",
                 "executed": false, "reason_code": "UNATTENDED_DENIED"}),
        ],
        json!({"outcome": "failed", "code": "QUOTA_EXHAUSTED", "error": "quota"}),
    );
    let (out, err) = render(
        Format::Json,
        true,
        false,
        &[Update::Text("x".into())],
        &result,
    );
    let objects = lines(&out);
    assert_eq!(objects.len(), 1);
    let object = &objects[0];
    assert_eq!(object["thread_id"], "t1");
    assert_eq!(object["outcome"], "failed");
    assert_eq!(object["code"], "QUOTA_EXHAUSTED");
    assert_eq!(object["denied"][0]["tool"], "shell");
    assert!(err.is_empty());
}

#[test]
fn text_piped_prints_the_final_text_once() {
    let result = finished(
        &[
            json!({"type": "token", "content": "draft", "model_iteration_id": "a"}),
            json!({"type": "token_retract", "model_iteration_id": "a"}),
            json!({"type": "token", "content": "answer\n", "model_iteration_id": "b"}),
        ],
        json!({}),
    );
    let updates = [
        Update::Text("draft".into()),
        Update::Retract,
        Update::Text("answer\n".into()),
    ];
    let (out, err) = render(Format::Text, false, false, &updates, &result);
    assert_eq!(out, "answer\n");
    assert!(err.is_empty());
}

#[test]
fn text_live_streams_and_closes_the_line() {
    let result = finished(&[json!({"type": "token", "content": "ab"})], json!({}));
    let updates = [Update::Text("a".into()), Update::Text("b".into())];
    let (out, _) = render(Format::Text, false, true, &updates, &result);
    assert_eq!(out, "ab\n");
}

#[test]
fn text_verbose_goes_to_stderr_and_failures_always_do() {
    let result = finished(
        &[
            json!({"type": "tool_result", "tool": "shell", "call_id": "c", "output": "no",
                 "executed": false, "reason_code": "UNATTENDED_DENIED"}),
        ],
        json!({"outcome": "failed", "code": "QUOTA_EXHAUSTED", "error": "quota gone"}),
    );
    let updates = [
        Update::Thinking("hm".into()),
        Update::ToolStart(tool(true, "")),
    ];
    let (out, quiet) = render(Format::Text, false, false, &updates, &result);
    assert!(out.is_empty());
    assert!(!quiet.contains("hm"));
    assert!(quiet.contains("shell"));
    assert!(quiet.contains("quota gone"));
    let (_, loud) = render(Format::Text, true, false, &updates, &result);
    assert!(loud.contains("hm"));
    assert!(loud.contains("read_file"));
}

#[test]
fn failed_before_start_has_code_and_message() {
    let (mut out, mut err) = (Vec::new(), Vec::new());
    {
        let mut output = Output::new(Format::Jsonl, false, false, &mut out, &mut err);
        output.end(&End::failed("TUI_BRIDGE_NOT_READY", "log in", 3));
    }
    let end = &lines(&String::from_utf8(out).unwrap())[0];
    assert_eq!(end["type"], "end");
    assert_eq!(end["outcome"], "failed");
    assert_eq!(end["code"], "TUI_BRIDGE_NOT_READY");
    assert_eq!(end["message"], "log in");
}

#[test]
fn truncate_respects_char_boundaries() {
    assert_eq!(truncate("abc", 5), "abc");
    assert_eq!(truncate("abc", 2), "ab");
    assert_eq!(truncate("\u{4e2d}\u{6587}", 4), "\u{4e2d}");
}
