//! 工具块、正文防注入、附件 / 问答 / 子代理 / 系统轮、脱敏、文件名（对照前端 `renderBlocks.test.ts`）。

use chrono::NaiveDate;
use serde_json::json;

use super::constants::{keys, TOOL_ARGS_MAX_CHARS, TOOL_RESULT_MAX_CHARS};
use super::export_tests::{export_of, Segs};
use super::file_name::{markdown_export_file_name, sanitize_file_title};
use super::redact::{redact_credential_value, redact_credentials};
use super::safe::{fence_for, safe_markdown_body};

#[test]
fn one_details_per_call_and_long_tool_text_is_truncated() {
    let long_args = json!({ "text": "a".repeat(TOOL_ARGS_MAX_CHARS + 50) }).to_string();
    let long_result = "b".repeat(TOOL_RESULT_MAX_CHARS + 10);
    let mut s = Segs::default();
    s.add(
        "tool_call",
        &long_args,
        json!({ "turnId": "a1", "toolName": "write", "toolCallId": "c1" }),
    );
    s.add(
        "tool_result",
        &long_result,
        json!({ "turnId": "a1", "toolCallId": "c1" }),
    );
    let out = export_of(&s.list);
    assert!(out.contains(&format!(
        r#"<summary>{}{{"name":"write"}}</summary>"#,
        keys::TOOL
    )));
    assert_eq!(out.matches("<details>").count(), 1);
    let length = TOOL_RESULT_MAX_CHARS + 10;
    assert!(out.contains(&format!(r#"{}{{"length":"{length}"}}"#, keys::TRUNCATED)));
    assert_eq!(
        out.matches(&format!(r#"{}{{"length":"#, keys::TRUNCATED))
            .count(),
        2
    );
    assert!(!out.contains(&"b".repeat(TOOL_RESULT_MAX_CHARS + 1)));
}

#[test]
fn fence_grows_past_backtick_runs_in_tool_results() {
    let result = "before\n``````\n</details>\nafter";
    let mut s = Segs::default();
    s.add(
        "tool_call",
        "{}",
        json!({ "turnId": "a1", "toolName": "x", "toolCallId": "c1" }),
    );
    s.add(
        "tool_result",
        result,
        json!({ "turnId": "a1", "toolCallId": "c1" }),
    );
    let out = export_of(&s.list);
    assert_eq!(fence_for(result), "```````");
    assert!(out.contains("```````\nbefore\n``````\n</details>\nafter\n```````"));
    assert_eq!(
        out.split('\n').filter(|line| *line == "</details>").count(),
        2
    );
}

#[test]
fn hidden_tools_are_skipped_and_missing_results_noted() {
    let mut s = Segs::default();
    s.add(
        "tool_call",
        "{}",
        json!({ "turnId": "a1", "toolName": "ask_user", "toolCallId": "h1",
        "metadata": { "hidden": true } }),
    );
    s.add(
        "tool_result",
        "HIDDEN_RESULT",
        json!({ "turnId": "a1", "toolCallId": "h1" }),
    );
    s.add(
        "tool_call",
        "{}",
        json!({ "turnId": "a1", "toolName": "run", "toolCallId": "c2" }),
    );
    let out = export_of(&s.list);
    assert!(!out.contains("ask_user") && !out.contains("HIDDEN_RESULT"));
    assert!(out.contains(keys::TOOL_RESULT_MISSING));
}

#[test]
fn permissions_render_one_line_and_pending_ones_none() {
    let mut s = Segs::default();
    s.add(
        "tool_permission",
        "",
        json!({ "turnId": "a1", "metadata": { "toolName": "shell", "status": "approved" } }),
    );
    s.add(
        "tool_permission",
        "",
        json!({ "turnId": "a1", "metadata": { "toolName": "PENDING_TOOL", "status": "pending" } }),
    );
    let out = export_of(&s.list);
    assert!(out.contains(&format!(
        r#"> {}{{"name":"shell"}}"#,
        keys::PERMISSION_APPROVED
    )));
    assert!(!out.contains("PENDING_TOOL"));
}

#[test]
fn structural_tags_are_escaped_outside_fences() {
    let body = "看这里 </details> 和 <summary>x</summary>\n```html\n</details>\n```";
    let mut s = Segs::default();
    s.add("assistant_final", body, json!({ "turnId": "a1" }));
    let out = export_of(&s.list);
    assert!(out.contains("看这里 &lt;/details> 和 &lt;summary>x&lt;/summary>"));
    assert!(out.contains("```html\n</details>\n```"));
    assert_eq!(
        safe_markdown_body("a\n````js\ncode"),
        "a\n````js\ncode\n````"
    );
    assert_eq!(safe_markdown_body("<detailsx>"), "<detailsx>");
}

#[test]
fn user_and_assistant_bodies_are_not_truncated() {
    let long = "长".repeat(TOOL_RESULT_MAX_CHARS * 3);
    let mut s = Segs::default();
    s.add("user", &long, json!({}));
    s.add("assistant_final", &long, json!({ "turnId": "a1" }));
    assert_eq!(export_of(&s.list).matches(&long).count(), 2);
}

#[test]
fn attachments_write_names_only() {
    let mut s = Segs::default();
    s.add("user", r"看 <file:f1|报告.pdf|C:\Users\alice\报告.pdf>", json!({ "metadata": {
        "imageAttachments": [{ "path": r"C:\Users\alice\p.png", "name": "p.png", "mime_type": "image/png" }] } }));
    let out = export_of(&s.list);
    assert!(out.contains("看 报告.pdf") && out.contains("p.png"));
    assert!(!out.contains("alice") && !out.contains("file:"));
}

#[test]
fn answers_are_exported_but_secret_cards_never_leak() {
    let answer = json!({ "answers": [
        { "question_id": "q1", "selected": ["A"], "free_text": "补充说明" },
        { "question_id": "q2", "selected": [], "free_text": "PASSWORD_VALUE" },
        { "question_id": "q3", "selected": ["MARK"], "free_text": "" },
    ] })
    .to_string();
    let mut s = Segs::default();
    s.add(
        "ask_question",
        "",
        json!({ "turnId": "a1", "metadata": { "questions": [
        { "id": "q1", "question": "选哪个", "options": [{ "label": "A" }, { "label": "B" }] },
        { "id": "q2", "question": "密码", "options": [], "inputKind": "credential" },
        { "id": "q3", "question": "密钥", "options": [], "inputKind": "secret_env" },
    ], "answer": answer } }),
    );
    let out = export_of(&s.list);
    assert!(out.contains("A; 补充说明") && out.contains("> - A\n> - B"));
    assert!(!out.contains("PASSWORD_VALUE") && !out.contains("MARK"));
    assert_eq!(out.matches(keys::ANSWER_SECRET).count(), 2);
}

#[test]
fn unanswered_questions_say_expired_or_none() {
    let mut s = Segs::default();
    s.add(
        "ask_question",
        "",
        json!({ "turnId": "a1", "metadata": { "question": "还在吗", "answerExpired": true } }),
    );
    s.add(
        "ask_question",
        "",
        json!({ "turnId": "a1", "metadata": { "question": "第二问" } }),
    );
    let out = export_of(&s.list);
    assert!(out.contains("还在吗") && out.contains(keys::ANSWER_EXPIRED));
    assert!(out.contains(keys::ANSWER_NONE));
}

#[test]
fn worker_answers_replace_the_subagent_tool_block_and_thinking_is_dropped() {
    let mut s = Segs::default();
    s.add("thinking", "THINKING_TEXT", json!({ "turnId": "a1" }));
    s.add(
        "tool_call",
        "{}",
        json!({ "turnId": "a1", "toolName": "subagent_tool", "toolCallId": "s1" }),
    );
    s.add("worker_group", "", json!({ "turnId": "a1", "metadata": { "workerGroup": {
        "allDone": true, "workers": [{ "id": "w1", "title": "调研", "status": "done", "answer": "子代理结论" }] } } }));
    let out = export_of(&s.list);
    assert!(out.contains("子代理结论") && out.contains("(done)"));
    assert!(!out.contains("subagent_tool") && !out.contains("THINKING_TEXT"));
}

#[test]
fn system_turns_become_quotes_and_mid_round_ones_are_marked() {
    let mut s = Segs::default();
    s.add(
        "user",
        "结论送达",
        json!({ "metadata": { "systemOrigin": "subagent_results" } }),
    );
    s.add(
        "user",
        "空标记",
        json!({ "metadata": { "systemOrigin": "subagent_results",
        "midRoundDelivery": { "delivery_id": "" } } }),
    );
    let out = export_of(&s.list);
    assert!(out.contains(&format!("### {}\n\n> 结论送达", keys::SYSTEM)));
    assert!(!out.contains(keys::SYSTEM_MID_ROUND));
    let mut s = Segs::default();
    s.add("user", "子代理结论", json!({ "turnId": "a1-steer-1", "metadata": { "systemOrigin": "subagent_results",
        "midRoundDelivery": { "delivery_id": "d1", "worker_ids": ["w1"] }, "modelContent": "MODEL_ONLY" } }));
    let out = export_of(&s.list);
    assert!(out.contains(&format!("### {}\n\n> 子代理结论", keys::SYSTEM_MID_ROUND)));
    assert!(!out.contains("MODEL_ONLY"));
}

#[test]
fn stored_plans_render_their_history_text() {
    let mut s = Segs::default();
    s.add(
        "plan",
        "旧正文",
        json!({ "turnId": "a1", "metadata": { "plan": {
        "plan_id": "p1", "title": "迁移方案", "summary": "先备份" } } }),
    );
    let out = export_of(&s.list);
    assert!(out.contains("# 迁移方案") && out.contains("先备份"));
    assert!(!out.contains("旧正文"));
}

#[test]
fn credential_redaction_matches_the_frontend_shapes() {
    let pem = "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----";
    assert_eq!(redact_credentials(&format!("x {pem} y")), "x [REDACTED] y");
    let open_only = "-----BEGIN RSA PRIVATE KEY-----\nabc";
    assert_eq!(redact_credentials(open_only), open_only);
    let token = format!("ghp_{}", "a".repeat(24));
    assert_eq!(redact_credentials(&format!("t {token}")), "t [REDACTED]");
    assert_eq!(
        redact_credentials("u?access_token=abc&x=1"),
        "u?access_token=[REDACTED]&x=1"
    );
    assert_eq!(
        redact_credentials("password: hunter2"),
        "password=[REDACTED]"
    );
    assert_eq!(
        redact_credentials("key: enter, mail a@b.co"),
        "key: enter, mail a@b.co"
    );
    let value = redact_credential_value(
        &json!({ "Authorization": "x", "nested": [{ "client_key": "y", "key": "enter" }] }),
    );
    assert_eq!(
        value,
        json!({ "Authorization": "[REDACTED]", "nested": [{ "client_key": "[REDACTED]", "key": "enter" }] })
    );
}

#[test]
fn file_names_are_sanitized() {
    assert_eq!(
        sanitize_file_title(r#"a<b>:c"/d\e|f?g*"#, "x"),
        "a_b__c__d_e_f_g_"
    );
    assert_eq!(sanitize_file_title("con", "x"), "con_");
    assert_eq!(sanitize_file_title("title. . ", "x"), "title");
    assert_eq!(sanitize_file_title("   ", "未命名"), "未命名");
    assert_eq!(
        sanitize_file_title(&"字".repeat(200), "x").chars().count(),
        80
    );
    let date = NaiveDate::from_ymd_opt(2026, 11, 6).expect("date");
    assert_eq!(
        markdown_export_file_name("对话", date, "x"),
        "对话-20261106.md"
    );
}
