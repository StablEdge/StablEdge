//! 宿主侧现算的五类呈现提示（纯 Rust）：审批详情、系统提示、提问摘要与来源、图表降级文本。
//! 文案键齐全、各现算函数直接调用，以及 `segment_hints` 填出的新字段与投影现算一致；与 TS 的对拍
//! 在共用夹具 phone_hints_zh.json / phone_hints_en.json。期望文字从语言包取，不另写文案表。

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::texts::{bundle, locales, non_empty};
use crate::view::approval::approval_detail;
use crate::view::chart::chart_text_for_mobile;
use crate::view::notices::{is_system_notice, notice_hint};
use crate::view::provider::segment_hints;
use crate::view::question_history::{answer_summary, question_source_name};
use crate::view::visible_text::{to_visible_text, INVISIBLE_CODE_POINT_RANGES};
use crate::view::{self, BridgeInput, BridgeState, Segment, Texts, ThreadInput, ThreadMeta};

const EN_US: &str = "en-US";
/// 审批卡、系统提示、提问摘要用到的 chat 键（唤醒状态另拼）。
const PHONE_CHAT_KEYS: &[&str] = &[
    "permission.mobile.crossProject",
    "permission.mobile.externalSession",
    "permission.mobile.loginSharingOn",
    "permission.mobile.loginSharingOff",
    "permission.conversationCreate.global",
    "permission.skillScript.networkDeclared",
    "permission.skillScript.networkExplicit",
    "permission.skillScript.networkAny",
    "permission.skillScript.skill",
    "permission.skillScript.path",
    "permission.skillScript.runtime",
    "permission.skillScript.timeout",
    "permission.skillScript.network",
    "permission.skillScript.localServicesRisk",
    "permission.skillScript.argv",
    "changes.files",
    "systemTurn.label",
    "systemTurn.peerUnknown",
    "systemTurn.pluginTitle",
    "peer.badge",
    "masterSlave.question.answerTag",
    "question.forwardMessage.note",
    "worker.bg.status.question",
];
const WAKE_STATUSES: &[&str] = &["done", "error", "cancelled", "timeout"];
/// 宿主的 tf_in 不认 i18next 复数后缀：带数量的键不许出现复数形式。
const PLURAL_PREFIX: &str = "changes.files_";

fn chat(texts: Texts, key: &str) -> String {
    texts.chat(key, &[]).unwrap_or_else(|| panic!("chat:{key}"))
}

fn object(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn segment(id: &str, seq: i64, kind: &str, content: &str, metadata: Value) -> Value {
    let role = if kind == "user" { "user" } else { "assistant" };
    json!({
        "id": id, "turnId": format!("r{seq}"), "seqNo": seq, "createdAt": seq * 10,
        "role": role, "segType": kind, "content": content, "metadata": metadata
    })
}

#[test]
fn locale_bundles_have_every_phone_key() {
    let mut keys: Vec<String> = PHONE_CHAT_KEYS
        .iter()
        .map(|key| (*key).to_owned())
        .collect();
    for status in WAKE_STATUSES {
        keys.push(format!("worker.bg.status.{status}"));
        keys.push(format!("worker.bg.terminalStatus.{status}"));
    }
    let mut missing: Vec<String> = Vec::new();
    for locale in locales() {
        let chat = bundle(&locale, "chat");
        let absent = keys.iter().filter(|key| !non_empty(&chat, key));
        missing.extend(absent.map(|key| format!("{locale} chat:{key}")));
        let plural = chat.keys().filter(|key| key.starts_with(PLURAL_PREFIX));
        missing.extend(plural.map(|key| format!("{locale} plural chat:{key}")));
    }
    assert!(missing.is_empty(), "missing, empty or plural: {missing:?}");
}

#[test]
fn approval_detail_without_hints() {
    let zh = Texts::default();
    let shell = object(json!({
        "toolName": "terminal",
        "approvalScope": "single_call",
        "subagentLabel": "  w1 ",
        "toolInput": { "action": "execute", "command": "ls -a", "secret_env": ["K", 1] }
    }));
    let action = zh
        .common("toolName.terminal.execute")
        .expect("terminal label");
    let expected = json!({
        "kind": "shell", "action": action, "detail": "ls -a",
        "risk": { "level": "normal", "codes": ["secret_env:K"] },
        "origin": { "subagent": "w1" }, "scope": "single_call", "allow": true
    });
    assert_eq!(approval_detail(&shell, zh), expected);
    let en = Texts::for_locale(EN_US);
    let sharing = object(json!({
        "toolName": "browser",
        "toolInput": { "action": "set_login_sharing", "enabled": false }
    }));
    let detail = approval_detail(&sharing, en);
    assert_eq!(detail["kind"], "browser");
    assert_eq!(
        detail["detail"],
        chat(en, "permission.mobile.loginSharingOff")
    );
    let unknown = object(json!({ "toolName": "mystery", "toolInput": { "b": 2, "a": [1] } }));
    let detail = approval_detail(&unknown, en);
    assert_eq!(detail["kind"], "other");
    assert_eq!(detail["action"], "mystery");
    assert_eq!(detail["detail"], r#"{"b":2,"a":[1]}"#);
    let bare = approval_detail(&Map::new(), en);
    assert_eq!(
        bare,
        json!({ "kind": "other", "action": "", "detail": "{}", "scope": "standard", "allow": true })
    );
}

#[test]
fn visible_text_escapes_invisible_code_points() {
    assert_eq!(
        to_visible_text("a\u{200b}b\u{202e}\n\t"),
        "a\\u200Bb\\u202E\n\\u0009"
    );
    assert_eq!(to_visible_text("中文 ok"), "中文 ok");
    for (lo, hi) in INVISIBLE_CODE_POINT_RANGES {
        for code in [*lo, *hi] {
            let c = char::from_u32(code).expect("range bounds are scalar values");
            assert_eq!(to_visible_text(&c.to_string()), format!("\\u{code:04X}"));
        }
    }
}

#[test]
fn notices_without_hints() {
    let en = Texts::for_locale(EN_US);
    let letter = json!({ "peerMessages": [{ "id": "m", "from_thread_id": "t9", "body": "hi" }] });
    let peer = Segment::from_value(&segment("p1", 1, "user", "letter", letter));
    assert!(is_system_notice(&peer));
    let hint = notice_hint(&peer, en).expect("peer notice");
    let unknown = chat(en, "systemTurn.peerUnknown");
    assert_eq!(hint.text, format!("{}: {unknown}", chat(en, "peer.badge")));
    assert_eq!(hint.notice["source"], "peer");
    assert_eq!(hint.notice["peers"][0]["from_thread_id"], "t9");
    let empty = Segment::from_value(&segment("e1", 2, "user", "  ", Value::Null));
    let generic = notice_hint(&empty, en).expect("empty user turn");
    assert_eq!(generic.text, chat(en, "systemTurn.label"));
    assert_eq!(generic.notice, json!({ "source": "generic" }));
    let images = json!({ "imageAttachments": [{ "path": "a.png" }] });
    let image = Segment::from_value(&segment("i1", 3, "user", "", images));
    assert!(!is_system_notice(&image) && notice_hint(&image, en).is_none());
    let user = Segment::from_value(&segment("u1", 4, "user", "hello", Value::Null));
    assert!(!is_system_notice(&user));
    let wake = "[Background subagent results]\n\nodd";
    let reply = Segment::from_value(&segment("a1", 5, "assistant_final", wake, Value::Null));
    assert!(!is_system_notice(&reply) && notice_hint(&reply, en).is_none());
    let legacy = Segment::from_value(&segment("w1", 6, "user", wake, Value::Null));
    let generic = notice_hint(&legacy, en).expect("legacy wake without entries");
    assert_eq!(generic.notice, json!({ "source": "generic", "body": wake }));
}

#[test]
fn question_summary_and_source_without_hints() {
    let (zh, en) = (Texts::default(), Texts::for_locale(EN_US));
    let answer = r#"{"answers":[{"question_id":"a","selected":["x","y"],"free_text":" more "}]}"#;
    let structured = object(json!({
        "questions": [{ "id": "a", "question": "Q?", "options": [{ "label": "x" }] }],
        "answer": answer
    }));
    let note = zh.chat("question.forwardMessage.note", &[("text", "more")]);
    let note = note.expect("forwardMessage.note");
    assert_eq!(
        answer_summary(&structured, zh),
        Some(format!("x、y；{note}"))
    );
    let legacy = object(json!({ "question": "Go?", "answer": "yes, , no" }));
    assert_eq!(answer_summary(&legacy, en).as_deref(), Some("yes, no"));
    assert_eq!(answer_summary(&legacy, zh).as_deref(), Some("yes、no"));
    let secret = object(json!({
        "questions": [{ "id": "k", "question": "Key?", "inputKind": "credential" }],
        "answer": "sk"
    }));
    assert_eq!(answer_summary(&secret, en), None);
    assert_eq!(
        answer_summary(&object(json!({ "question": "Q?" })), en),
        None
    );
    let source = |raw: Value| question_source_name(&object(json!({ "questionSource": raw })));
    assert_eq!(source(json!({ "workerId": " w1 ", "name": "  " })), "w1");
    assert_eq!(
        source(json!({ "workerId": "w1", "name": " Planner " })),
        "Planner"
    );
    assert_eq!(source(json!({ "workerId": "", "name": "Planner" })), "");
    assert_eq!(source(json!("w1")), "");
    assert_eq!(question_source_name(&Map::new()), "");
}

#[test]
fn chart_text_degrades_closed_fences_only() {
    let table = "| a | b |\n| --- | --- |\n| x | 1 |";
    let body = r#"{"v":1,"type":"bar","columns":["a","b"],"rows":[["x",1.0]],"x":"a","y":"b"}"#;
    let chart = format!("```stabledge-chart\n{body}\n```");
    assert_eq!(chart_text_for_mobile(&chart), table);
    assert_eq!(
        chart_text_for_mobile(&format!("~~~ stabledge-chart\n{body}\n~~~~")),
        table
    );
    let kept = [
        "plain text".to_owned(),
        format!("```stabledge-chart\n{body}"),
        format!("````stabledge-chart\n{body}\n```"),
        format!("    ```stabledge-chart\n{body}\n```"),
        format!("```stabledge-charts\n{body}\n```"),
        "```stabledge-chart\n{not json}\n```".to_owned(),
    ];
    for text in &kept {
        assert_eq!(&chart_text_for_mobile(text), text);
    }
    let unsafe_title = format!(
        "```stabledge-chart\n{}\n```",
        body.replace(r#""x":"a""#, r#""title":"see https://a.io","x":"a""#)
    );
    assert_eq!(chart_text_for_mobile(&unsafe_title), unsafe_title);
}

fn hint_thread() -> ThreadInput {
    let approval = json!({
        "approvalId": "ap1", "toolName": "terminal", "status": "pending",
        "toolInput": { "action": "execute", "command": "make" }
    });
    let mut done = approval.clone();
    done["approvalId"] = json!("ap2");
    done["status"] = json!("allowed");
    let question = json!({
        "questionId": "q1", "question": "Pick?", "answer": "x",
        "questionSource": { "workerId": "w1", "name": "Planner" }
    });
    let letter = json!({ "peerMessages": [{ "id": "m", "from_thread_id": "t9", "body": "hi" }] });
    let chart = "```stabledge-chart\n{\"v\":1,\"type\":\"bar\",\"columns\":[\"a\",\"b\"],\"rows\":[[\"x\",1]],\"x\":\"a\",\"y\":\"b\"}\n```";
    ThreadInput {
        meta: ThreadMeta {
            id: "t1".into(),
            title: "Phone".into(),
            updated_at: 10,
            ..ThreadMeta::default()
        },
        segments: vec![
            segment("u1", 1, "user", "go", Value::Null),
            segment("n1", 2, "user", "letter", letter),
            segment("s-q1", 3, "ask_question", "", question),
            segment("a1", 4, "assistant_final", chart, Value::Null),
            segment("a2", 5, "assistant_final", " plain ", Value::Null),
            segment("s-ap1", 6, "tool_permission", "", approval),
            segment("s-ap2", 7, "tool_permission", "", done),
        ],
        ..ThreadInput::default()
    }
}

/// `segment_hints` 现算的五类提示与投影自己现算的一致：带不带提示，快照与消息帧都相同。
#[test]
fn segment_hints_fill_phone_fields() {
    let en = Texts::for_locale(EN_US);
    let thread = hint_thread();
    let hints = segment_hints(&thread, en, None);
    let parsed: Vec<Segment> = thread.segments.iter().map(Segment::from_value).collect();
    let approval = hints["s-ap1"].approval.clone();
    assert_eq!(approval, Some(approval_detail(&parsed[5].metadata, en)));
    assert!(!hints.contains_key("s-ap2") && !hints.contains_key("u1"));
    let notice = hints["n1"].notice.as_ref().expect("notice hint");
    let live = notice_hint(&parsed[1], en).expect("live notice");
    assert_eq!((&notice.text, &notice.notice), (&live.text, &live.notice));
    assert_eq!(hints["s-q1"].answer_summary.as_deref(), Some("x"));
    assert_eq!(hints["s-q1"].question_source.as_deref(), Some("Planner"));
    assert_eq!(
        hints["a1"].text.as_deref(),
        Some("| a | b |\n| --- | --- |\n| x | 1 |")
    );
    assert!(!hints.contains_key("a2"));
    let input = |hints: HashMap<String, _>| BridgeInput {
        locale: Some(EN_US.into()),
        online: vec!["p1".into()],
        threads: vec![ThreadInput {
            hints,
            ..hint_thread()
        }],
        ..BridgeInput::default()
    };
    let frames = |input: &BridgeInput| {
        let mut state = BridgeState::default();
        let snapshot = view::snapshot(&mut state, input).body;
        let messages = view::conversation_messages(&mut state, input, "t1");
        (
            snapshot,
            messages.map(|frame| frame.body).unwrap_or(Value::Null),
        )
    };
    let bare = frames(&input(HashMap::new()));
    assert_eq!(bare, frames(&input(hints)));
    let need = &bare.0["needs"][0];
    assert_eq!(need["id"], "a:ap1");
    assert_eq!(need["approval"], approval.unwrap_or(Value::Null));
    assert_eq!(bare.1["messages"][1]["kind"], "notice");
}
