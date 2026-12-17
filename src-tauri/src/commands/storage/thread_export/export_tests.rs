//! 导出整篇：注入内容不出现、压缩前轮次保留、脱敏、页眉（对照前端 `exportMarkdown.test.ts`）。

use serde_json::{json, Map, Value};

use super::constants::{DEFINITION_BODY_TAG, DEFINITION_FOOT_TAG, DEFINITION_HEAD_TAG};
use super::{collect, export_markdown, keys, ExportInput};

/// 段构造器：序号自增，`turnId` 缺省为 `turn-<序号>`（同前端 `testFixtures.ts`）。
#[derive(Default)]
pub(super) struct Segs {
    seq: u64,
    pub list: Vec<Value>,
}

impl Segs {
    pub fn add(&mut self, seg_type: &str, content: &str, extra: Value) -> u64 {
        self.seq += 1;
        let mut seg = json!({
            "id": format!("s{}", self.seq),
            "threadId": "t1",
            "turnId": format!("turn-{}", self.seq),
            "seqNo": self.seq,
            "createdAt": self.seq,
            "segType": seg_type,
            "content": content,
        });
        if let (Some(target), Value::Object(extra)) = (seg.as_object_mut(), extra) {
            target.extend(extra);
        }
        self.list.push(seg);
        self.seq
    }
}

/// 假翻译：键名 + 插值参数（JSON），断言里能直接看出用了哪条文案。
pub(super) fn fake_t(key: &str, params: &[(&str, &str)]) -> String {
    if params.is_empty() {
        return key.to_owned();
    }
    let map: Map<String, Value> = params
        .iter()
        .map(|(name, value)| ((*name).to_owned(), Value::String((*value).to_owned())))
        .collect();
    format!("{key}{}", Value::Object(map))
}

pub(super) fn export_of(segments: &[Value]) -> String {
    export_with(segments, "t", None, None)
}

fn export_with(
    segments: &[Value],
    title: &str,
    forked_from_title: Option<&str>,
    streaming_turn_id: Option<&str>,
) -> String {
    let input = ExportInput {
        title,
        segments,
        now_text: "2026-11-06 12:00:00",
        forked_from_title,
        streaming_turn_id,
    };
    export_markdown(&input, &fake_t)
}

fn tag(name: &str, close: bool) -> String {
    format!("<{}{name}>", if close { "/" } else { "" })
}

#[test]
fn injected_metadata_is_never_read() {
    let head = format!(
        "{}\ntime: x\n{}",
        tag(DEFINITION_HEAD_TAG, false),
        tag(DEFINITION_HEAD_TAG, true)
    );
    let mut s = Segs::default();
    s.add("user", "用户原文", json!({ "turnId": "u1", "metadata": {
        "modelContent": format!("{head}\n{}\n用户原文\n{}", tag(DEFINITION_BODY_TAG, false), tag(DEFINITION_BODY_TAG, true)),
        "definitionState": { "keys": { "time": "x" } } } }));
    s.add(
        "tool_call",
        r#"{"path":"a"}"#,
        json!({ "turnId": "a1", "toolName": "read",
        "toolCallId": "c1", "metadata": { "wireArgs": "SECRET_WIRE" } }),
    );
    s.add(
        "tool_result",
        "ok",
        json!({ "turnId": "a1", "toolCallId": "c1",
        "metadata": { "definitionReminder": "REMINDER", "modelContent": "MODEL_ONLY" } }),
    );
    s.add(
        "summary",
        "摘要正文",
        json!({ "metadata": { "reissueHead": head,
        "attachmentsText": "SKILL_TEXT", "skillRuntimeState": [], "messagesCompacted": 3 } }),
    );
    let out = export_of(&s.list);
    assert!(out.contains("用户原文"));
    assert!(!out.contains("definition-"));
    for marker in [
        "SECRET_WIRE",
        "MODEL_ONLY",
        "SKILL_TEXT",
        "摘要正文",
        "REMINDER",
    ] {
        assert!(!out.contains(marker), "{marker} leaked");
    }
}

#[test]
fn projection_keeps_only_whitelisted_metadata() {
    let raw = json!({ "segType": "user", "content": "原文", "metadata": {
        "modelContent": "INJECTED", "wireArgs": "INJECTED", "systemOrigin": "peer_message",
        "midRoundDelivery": { "delivery_id": "d1", "worker_ids": ["w1"] } } });
    let seg = collect::project_for_export(&raw);
    assert_eq!(seg.content, "原文");
    let keys: Vec<&str> = seg.metadata.keys().map(String::as_str).collect();
    assert_eq!(keys, ["systemOrigin", "midRoundDelivery"]);
}

#[test]
fn content_with_definition_blocks_keeps_only_body() {
    let content = format!(
        "{}\nfrom: main\n{}\n{}\n正文 &lt;{DEFINITION_FOOT_TAG}> 示例\n{}\n{}\nx: y\n{}",
        tag(DEFINITION_HEAD_TAG, false),
        tag(DEFINITION_HEAD_TAG, true),
        tag(DEFINITION_BODY_TAG, false),
        tag(DEFINITION_BODY_TAG, true),
        tag(DEFINITION_FOOT_TAG, false),
        tag(DEFINITION_FOOT_TAG, true),
    );
    let mut s = Segs::default();
    s.add("user", &content, json!({}));
    let out = export_of(&s.list);
    assert!(out.contains(&format!("正文 <{DEFINITION_FOOT_TAG}> 示例")));
    assert!(!out.contains("from: main") && !out.contains("x: y"));
}

#[test]
fn compacted_turns_are_kept_and_summary_hidden() {
    let mut s = Segs::default();
    s.add("user", "第一问", json!({ "turnId": "u1" }));
    let a1 = s.add("assistant_final", "第一答", json!({ "turnId": "a1" }));
    s.add(
        "summary",
        "摘要正文",
        json!({ "metadata": { "messagesCompacted": 2 } }),
    );
    s.add("user", "第二问", json!({ "turnId": "u2" }));
    s.add(
        "summary",
        "后台摘要",
        json!({ "metadata": { "coversThroughSeqNo": a1, "messagesCompacted": 2 } }),
    );
    let out = export_of(&s.list);
    for text in ["第一问", "第一答", "第二问", keys::COMPACTED] {
        assert!(out.contains(text), "{text} missing");
    }
    assert!(!out.contains("摘要正文") && !out.contains("后台摘要"));
}

#[test]
fn summary_is_written_when_originals_are_gone() {
    let mut s = Segs::default();
    s.add(
        "summary",
        "只剩摘要",
        json!({ "metadata": { "messagesCompacted": 6 } }),
    );
    s.add("user", "后来的问题", json!({}));
    let out = export_of(&s.list);
    assert!(out.contains("只剩摘要") && out.contains(keys::SUMMARY_ONLY));
}

#[test]
fn credentials_are_masked_but_bare_key_email_and_home_stay() {
    let mut s = Segs::default();
    s.add(
        "user",
        "我的 key 是 sk-1234567890abcdefghijklmnop，Bearer abcdefgh12345，api_key=zzz",
        json!({}),
    );
    let args = json!({ "apiKey": "v1", "access_token": "v2", "key": "enter" }).to_string();
    s.add(
        "tool_call",
        &args,
        json!({ "turnId": "a1", "toolName": "pc", "toolCallId": "c1" }),
    );
    s.add(
        "tool_result",
        r"mail bob@example.com at C:\Users\x\a.txt",
        json!({ "turnId": "a1", "toolCallId": "c1" }),
    );
    s.add(
        "assistant_final",
        "按 key: enter 即可",
        json!({ "turnId": "a1" }),
    );
    let out = export_of(&s.list);
    for leaked in [
        "sk-1234567890abcdefghijklmnop",
        "abcdefgh12345",
        "zzz",
        "v1",
        "v2",
    ] {
        assert!(!out.contains(leaked), "{leaked} leaked");
    }
    assert!(out.contains(r#""key": "enter""#));
    assert!(out.contains("key: enter"));
    assert!(out.contains("bob@example.com"));
    assert!(out.contains(r"C:\Users\x\a.txt"));
}

#[test]
fn header_notes_fork_and_streaming_and_skips_live_turn() {
    let mut s = Segs::default();
    s.add("user", "问", json!({ "turnId": "u1" }));
    s.add("assistant_final", "流式半截", json!({ "turnId": "live" }));
    let out = export_with(&s.list, "标题", Some("父对话"), Some("live"));
    assert!(out.contains(&format!(r#"{}{{"title":"父对话"}}"#, keys::FORKED_FROM)));
    assert!(out.contains(keys::STREAMING));
    assert!(!out.contains("流式半截"));
    assert!(out.starts_with("# 标题\n") && out.ends_with('\n'));
}

#[test]
fn blank_titles_fall_back_to_untitled() {
    let out = export_with(&[], " ", Some(""), None);
    assert!(out.contains(&format!("# {}", keys::UNTITLED)));
    assert!(out.contains(&format!(
        r#"{}{{"title":"{}"}}"#,
        keys::FORKED_FROM,
        keys::UNTITLED
    )));
}
