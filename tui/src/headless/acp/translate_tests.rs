use serde_json::{json, Map, Value};

use super::*;
use crate::headless::codes::MAX_TOKENS_CODE;
use crate::msg::RemoteError;

fn call(id: &str, name: &str, input: Value, output: Option<Value>, ok: bool) -> ToolCall {
    ToolCall {
        call_id: id.into(),
        name: name.into(),
        input,
        output,
        ok,
    }
}

fn result(outcome: Option<Outcome>, code: Option<&str>) -> TurnResult {
    // 有私有字段，不能用结构体更新语法。
    let mut result = TurnResult::default();
    result.outcome = outcome;
    result.code = code.map(str::to_owned);
    result.message = code.map(|_| "boom".to_owned());
    result
}

fn remote(code: &str) -> CallError {
    CallError::Remote(RemoteError {
        code: code.into(),
        ..RemoteError::default()
    })
}

fn data_code(error: &RpcError) -> Option<&str> {
    error.data.as_ref()?.get(DATA_CODE_FIELD)?.as_str()
}

#[test]
fn tool_kinds_follow_the_table() {
    let kind = |name: &str, input: Value| tool_kind(name, &input);
    assert_eq!(
        kind("text_file", json!({"action": "modify"})),
        ToolKind::Edit
    );
    assert_eq!(
        kind("text_file", json!({"action": "create"})),
        ToolKind::Edit
    );
    assert_eq!(
        kind("text_file", json!({"action": "search"})),
        ToolKind::Search
    );
    assert_eq!(kind("text_file", json!({"action": "read"})), ToolKind::Read);
    // 入参是 JSON 字符串时也认（同终端版的摘要）。
    assert_eq!(
        kind("text_file", json!(r#"{"action":"modify"}"#)),
        ToolKind::Edit
    );
    assert_eq!(kind("web_search", Value::Null), ToolKind::Search);
    assert_eq!(kind("pdf_read", Value::Null), ToolKind::Read);
    assert_eq!(kind("view_image", Value::Null), ToolKind::Read);
    assert_eq!(kind("terminal", Value::Null), ToolKind::Execute);
    assert_eq!(kind("shell", Value::Null), ToolKind::Execute);
    assert_eq!(kind("fetch_page", Value::Null), ToolKind::Fetch);
    assert_eq!(kind("browser", Value::Null), ToolKind::Fetch);
    assert_eq!(kind("todo_write", Value::Null), ToolKind::Think);
    assert_eq!(kind("mcp__x__y", Value::Null), ToolKind::Other);
}

#[test]
fn titles_never_come_out_empty() {
    assert!(!tool_title("text_file", &json!({"action": "read", "path": "a.rs"})).is_empty());
    assert!(!tool_title("some_new_tool", &Value::Null).is_empty());
}

#[test]
fn text_and_thinking_become_chunks() {
    let mut announced = HashSet::new();
    assert_eq!(
        session_update(&Update::Text("hi".into()), &mut announced),
        Some(SessionUpdate::AgentMessageChunk {
            content: TextContent::of("hi")
        })
    );
    assert_eq!(
        session_update(&Update::Thinking("hmm".into()), &mut announced),
        Some(SessionUpdate::AgentThoughtChunk {
            content: TextContent::of("hmm")
        })
    );
    assert_eq!(
        session_update(&Update::Text(String::new()), &mut announced),
        None
    );
    assert_eq!(session_update(&Update::Retract, &mut announced), None);
}

#[test]
fn tool_start_then_end_is_call_then_update() {
    let mut announced = HashSet::new();
    let start = call("c1", "terminal", json!({"command": "ls"}), None, true);
    let Some(SessionUpdate::ToolCall(begun)) =
        session_update(&Update::ToolStart(start), &mut announced)
    else {
        panic!("expected tool_call");
    };
    assert_eq!(begun.tool_call_id, "c1");
    assert_eq!(begun.kind, Some(ToolKind::Execute));
    assert_eq!(begun.status, Some(ToolStatus::InProgress));
    assert_eq!(begun.raw_input, Some(json!({"command": "ls"})));
    assert!(begun.title.is_some());

    let end = call(
        "c1",
        "terminal",
        json!({"command": "ls"}),
        Some(json!("a\nb")),
        true,
    );
    let Some(SessionUpdate::ToolCallUpdate(done)) =
        session_update(&Update::ToolEnd(end), &mut announced)
    else {
        panic!("expected tool_call_update");
    };
    assert_eq!(done.tool_call_id, "c1");
    assert_eq!(done.status, Some(ToolStatus::Completed));
    assert_eq!(done.title, None);
    assert_eq!(done.raw_output, Some(json!("a\nb")));
    assert_eq!(
        done.content,
        Some(vec![ToolCallContent::Content {
            content: TextContent::of("a\nb")
        }])
    );
}

#[test]
fn end_without_start_is_a_full_failed_call() {
    let mut announced = HashSet::new();
    let end = call(
        "c2",
        "shell",
        json!({"command": "rm"}),
        Some(json!("blocked")),
        false,
    );
    let Some(SessionUpdate::ToolCall(full)) = session_update(&Update::ToolEnd(end), &mut announced)
    else {
        panic!("expected tool_call");
    };
    assert_eq!(full.status, Some(ToolStatus::Failed));
    assert!(full.title.is_some());
    assert_eq!(full.kind, Some(ToolKind::Execute));
    assert!(announced.contains("c2"));
}

#[test]
fn long_tool_output_is_cut_in_content_but_whole_in_raw_output() {
    let mut announced = HashSet::from(["c3".to_owned()]);
    let long = "x".repeat(TOOL_OUTPUT_MAX * 2);
    let end = call("c3", "pdf_read", Value::Null, Some(json!(long)), true);
    let Some(SessionUpdate::ToolCallUpdate(done)) =
        session_update(&Update::ToolEnd(end), &mut announced)
    else {
        panic!("expected tool_call_update");
    };
    let Some(
        [ToolCallContent::Content {
            content: TextContent::Text { text },
        }],
    ) = done.content.as_deref()
    else {
        panic!("expected one text content");
    };
    assert_eq!(text.len(), TOOL_OUTPUT_MAX);
    assert_eq!(done.raw_output, Some(json!(long)));
}

#[test]
fn todos_become_a_plan() {
    let todo = |content: &str, status: &str| Todo {
        id: None,
        content: content.into(),
        status: status.into(),
    };
    let update = Update::Todos(vec![
        todo("a", "completed"),
        todo("b", "in_progress"),
        todo("c", "pending"),
        todo("d", "blocked"),
    ]);
    let Some(SessionUpdate::Plan { entries }) = session_update(&update, &mut HashSet::new()) else {
        panic!("expected plan");
    };
    let statuses: Vec<&str> = entries.iter().map(|entry| entry.status.as_str()).collect();
    assert_eq!(
        statuses,
        vec!["completed", "in_progress", "pending", "pending"]
    );
    assert!(entries.iter().all(|entry| entry.priority == PLAN_PRIORITY));
}

#[test]
fn replay_keeps_order_and_roles() {
    let updates = replay(&json!([
        {"role": "user", "seg_type": "text", "content": "question"},
        {"role": "assistant", "seg_type": "thinking", "content": "hmm"},
        {"role": "assistant", "seg_type": "tool", "tool_name": "web_search", "content": "results"},
        {"role": "assistant", "seg_type": "text", "content": ""},
        {"role": "assistant", "seg_type": "text", "content": "answer"}
    ]));
    assert_eq!(updates.len(), 4);
    assert_eq!(
        updates[0],
        SessionUpdate::UserMessageChunk {
            content: TextContent::of("question")
        }
    );
    assert_eq!(
        updates[1],
        SessionUpdate::AgentThoughtChunk {
            content: TextContent::of("hmm")
        }
    );
    let SessionUpdate::ToolCall(tool) = &updates[2] else {
        panic!("expected tool_call");
    };
    assert_eq!(tool.tool_call_id, "replay-2");
    assert_eq!(tool.kind, Some(ToolKind::Search));
    assert_eq!(tool.status, Some(ToolStatus::Completed));
    assert_eq!(
        updates[3],
        SessionUpdate::AgentMessageChunk {
            content: TextContent::of("answer")
        }
    );
    assert!(replay(&Value::Null).is_empty());
}

#[test]
fn finish_maps_outcomes_to_stop_reasons() {
    assert_eq!(
        finish(&result(Some(Outcome::Completed), None), false),
        Ok(StopReason::EndTurn)
    );
    assert_eq!(
        finish(&result(Some(Outcome::Aborted), None), false),
        Ok(StopReason::Cancelled)
    );
    // 取消过的一轮不管怎么结束都回 cancelled（规范要求）。
    let failed = result(Some(Outcome::Failed), Some("QUOTA_EXHAUSTED"));
    assert_eq!(finish(&failed, true), Ok(StopReason::Cancelled));
    let cut = result(Some(Outcome::Failed), Some(MAX_TOKENS_CODE));
    assert_eq!(finish(&cut, false), Ok(StopReason::MaxTokens));
    // 现在的链路：`code` 为空，标记只在 `error` 原文里。
    let mut in_text = result(Some(Outcome::Failed), None);
    in_text.message = Some("Backend LLM error: MAX_TOKENS_TRUNCATED: hit the limit".to_owned());
    assert_eq!(finish(&in_text, false), Ok(StopReason::MaxTokens));
    // 纳偏成功按 completed 结束的不算截断。
    let mut repaired = result(Some(Outcome::Completed), None);
    repaired.message = in_text.message.clone();
    assert_eq!(finish(&repaired, false), Ok(StopReason::EndTurn));
}

#[test]
fn failed_turns_become_errors_by_category() {
    let quota = finish(
        &result(Some(Outcome::Failed), Some("QUOTA_EXHAUSTED")),
        false,
    )
    .unwrap_err();
    assert_eq!(quota.code, errors::TURN_FAILED);
    assert_eq!(data_code(&quota), Some("QUOTA_EXHAUSTED"));
    assert_eq!(
        quota.data.as_ref().unwrap()[DATA_MESSAGE_FIELD],
        json!("boom")
    );

    let auth = turn_error("DESKTOP_SESSION_REVOKED", "x");
    assert_eq!(auth.code, errors::AUTH_REQUIRED);
    let bad = turn_error("TUI_BRIDGE_TOO_MANY_ATTACHMENTS", "x");
    assert_eq!(bad.code, errors::INVALID_PARAMS);
    let busy = turn_error(codes::TURN_BUSY, "x");
    assert_eq!(busy.code, errors::INTERNAL);
    assert_eq!(data_code(&busy), Some(codes::TURN_BUSY));
    assert_eq!(
        turn_error("REAL_NAME_REQUIRED", "x").code,
        errors::TURN_FAILED
    );
}

#[test]
fn setup_errors_keep_the_host_code() {
    let auth = setup_error(&remote("TUI_BRIDGE_NOT_READY"));
    assert_eq!(auth.code, errors::AUTH_REQUIRED);
    assert_eq!(data_code(&auth), Some("TUI_BRIDGE_NOT_READY"));
    assert_eq!(
        setup_error(&remote(codes::NOT_FOUND)).code,
        errors::INVALID_PARAMS
    );
    assert_eq!(
        setup_error(&remote("TUI_BRIDGE_BAD_REQUEST")).code,
        errors::INVALID_PARAMS
    );
    assert_eq!(
        setup_error(&remote("SOMETHING_ELSE")).code,
        errors::INTERNAL
    );
    let lost = setup_error(&CallError::Lost { io_error: true });
    assert_eq!(lost.code, errors::INTERNAL);
    assert_eq!(data_code(&lost), Some(HOST_LOST_CODE));
}

fn permission_frame(turn_wide: bool) -> Value {
    json!({
        "approval_id": "ap1",
        "tool_name": "terminal",
        "tool_input": {"command": "cargo build"},
        "session_key": "k",
        "turn_wide_allowed": turn_wide,
        "timeout_seconds": 300
    })
}

#[test]
fn permission_request_offers_scopes() {
    let request = permission_request("s1", &permission_frame(false));
    assert_eq!(request.session_id, "s1");
    assert_eq!(request.tool_call.tool_call_id, "ap1");
    assert_eq!(request.tool_call.kind, Some(ToolKind::Execute));
    assert_eq!(request.tool_call.status, Some(ToolStatus::Pending));
    let ids: Vec<&str> = request
        .options
        .iter()
        .map(|option| option.option_id.as_str())
        .collect();
    assert_eq!(ids, vec![scopes::ONCE, scopes::CATEGORY, OPTION_REJECT]);
    let kinds: Vec<PermissionKind> = request.options.iter().map(|option| option.kind).collect();
    assert_eq!(
        kinds,
        vec![
            PermissionKind::AllowOnce,
            PermissionKind::AllowAlways,
            PermissionKind::RejectOnce
        ]
    );
    let wide = permission_request("s1", &permission_frame(true));
    let ids: Vec<&str> = wide
        .options
        .iter()
        .map(|option| option.option_id.as_str())
        .collect();
    assert_eq!(
        ids,
        vec![scopes::ONCE, scopes::CATEGORY, scopes::TURN, OPTION_REJECT]
    );
}

#[test]
fn approve_params_follow_the_picked_option() {
    let frame = permission_frame(false);
    let approve = |option: Option<&str>| approve_params(&frame, option);
    assert_eq!(
        approve(Some(scopes::CATEGORY)),
        json!({"approval_id": "ap1", "approved": true, "tool_name": "terminal", "scope": "category"})
    );
    assert_eq!(approve(Some(scopes::ONCE))["scope"], json!("once"));
    for rejected in [None, Some(OPTION_REJECT), Some("bogus"), Some(scopes::TURN)] {
        let params = approve(rejected);
        assert_eq!(params["approved"], json!(false), "{rejected:?}");
        assert_eq!(params["scope"], json!("once"));
    }
    let wide = permission_frame(true);
    assert_eq!(
        approve_params(&wide, Some(scopes::TURN))["scope"],
        json!("turn")
    );
}

fn questions() -> Vec<Value> {
    vec![
        json!({"id": "q1", "question": "Which?", "options": [{"label": "A"}, {"label": "B", "description": "b"}], "allow_multiple": false}),
        json!({"id": "q2", "question": "Pick some", "options": ["X", "Y"], "allow_multiple": true}),
        json!({"id": "q3", "question": "Name?", "options": [], "input_kind": "text"}),
        json!({"id": "q4", "question": "Password", "input_kind": "credential"}),
    ]
}

#[test]
fn elicitation_builds_a_form_without_gui_only_questions() {
    let form = elicitation("s1", &questions()).unwrap();
    assert_eq!(form.session_id, "s1");
    assert_eq!(form.mode, "form");
    assert_eq!(
        form.requested_schema,
        json!({
            "type": "object",
            "properties": {
                "q1": {"type": "string", "title": "Which?", "enum": ["A", "B"]},
                "q2": {"type": "array", "title": "Pick some", "items": {"type": "string", "enum": ["X", "Y"]}},
                "q3": {"type": "string", "title": "Name?"}
            }
        })
    );
    let single = elicitation("s1", &questions()[..1]).unwrap();
    assert_eq!(single.message, "Which?");
    assert!(elicitation("s1", &questions()[3..]).is_none());
}

#[test]
fn accepted_form_fills_answers() {
    let mut content = Map::new();
    content.insert("q1".into(), json!("B"));
    content.insert("q2".into(), json!(["X", "Y"]));
    content.insert("q3".into(), json!("Ann"));
    let response = ElicitationResponse {
        action: ELICITATION_ACCEPT.into(),
        content: Some(content),
    };
    let answers = answers(&questions(), Some(&response), false);
    assert_eq!(
        answers[0],
        json!({"question_id": "q1", "selected": ["B"], "free_text": ""})
    );
    assert_eq!(
        answers[1],
        json!({"question_id": "q2", "selected": ["X", "Y"], "free_text": ""})
    );
    assert_eq!(
        answers[2],
        json!({"question_id": "q3", "selected": [], "free_text": "Ann"})
    );
    // 凭据题不进表单，回拒绝标记。
    assert_eq!(answers[3]["selected"], json!(["credential_declined"]));
    let marked = super::answers(&questions(), Some(&response), true);
    assert_eq!(marked[3]["selected"], json!([prompts::UNSUPPORTED_MARKER]));
}

#[test]
fn declined_or_missing_form_answers_nothing() {
    let decline = ElicitationResponse {
        action: "decline".into(),
        content: None,
    };
    for response in [Some(&decline), None] {
        let answers = answers(&questions(), response, false);
        assert_eq!(answers.len(), 4);
        for answer in &answers[..3] {
            assert_eq!(answer["selected"], json!([]));
            assert!(!answer["free_text"].as_str().unwrap().is_empty());
        }
    }
}

#[test]
fn questions_without_ids_use_their_index() {
    let questions = vec![json!({"question": "Q", "options": ["A"]})];
    let form = elicitation("s", &questions).unwrap();
    assert!(form.requested_schema["properties"].get("0").is_some());
    let mut content = Map::new();
    content.insert("0".into(), json!("A"));
    let response = ElicitationResponse {
        action: ELICITATION_ACCEPT.into(),
        content: Some(content),
    };
    assert_eq!(
        answers(&questions, Some(&response), false)[0]["selected"],
        json!(["A"])
    );
}
