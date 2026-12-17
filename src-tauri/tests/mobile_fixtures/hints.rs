//! 呈现提示与各输入类型（纯 Rust）：提示由调用方算好传进来，TS 侧自己从文案表算，所以不进共用夹具。

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::view::types::{MobileFolder, NeedInput, NoticeHint, ToolHint};
use crate::view::{
    self, BridgeInput, BridgeState, CardTimeouts, ErrorNotice, HarnessInput, ProjectInput,
    QueueInput, SafetyInput, SegmentHints, SettingInput, ThreadInput, ThreadMeta,
};
use crate::{pretty, SNAPSHOT};

fn segment(id: &str, turn: &str, seq: i64, role: &str, kind: &str, content: &str) -> Value {
    json!({
        "id": id,
        "turnId": turn,
        "seqNo": seq,
        "createdAt": seq * 10,
        "role": role,
        "segType": kind,
        "content": content
    })
}

fn segments() -> Vec<Value> {
    let mut question = segment("qx", "r2", 2, "assistant", "ask_question", "");
    question["metadata"] = json!({
        "questionId": "qx",
        "questions": [{ "question": "Color?", "options": [{ "label": "red" }] }],
        "answer": "red"
    });
    let prompt = r#"{"prompt":"cat"}"#;
    let mut call = segment("s-c1", "r2", 3, "assistant", "tool_call", prompt);
    call["toolName"] = json!("image_gen");
    call["toolCallId"] = json!("c1");
    let mut result = segment("s-r1", "r2", 4, "assistant", "tool_result", "error: quota");
    result["toolName"] = json!("image_gen");
    result["toolCallId"] = json!("c1");
    let mut approval = segment("s-ap9", "r4", 7, "assistant", "tool_permission", "");
    approval["metadata"] = json!({
        "approvalId": "ap9",
        "toolName": "browser",
        "toolInput": { "url": "https://example.com" },
        "timeoutCategory": "browser",
        "timeoutSeconds": 60,
        "status": "pending"
    });
    let chart = "```chart\n{}\n```";
    vec![
        segment("n1", "r1", 1, "user", "user", "wake up"),
        question,
        call,
        result,
        segment("a1", "r2", 5, "assistant", "assistant_final", chart),
        segment("u2", "r3", 6, "user", "user", "next"),
        approval,
    ]
}

fn hints() -> HashMap<String, SegmentHints> {
    let notice = SegmentHints {
        notice: Some(NoticeHint {
            text: "已唤醒".into(),
            notice: json!({ "kind": "wake" }),
        }),
        ..SegmentHints::default()
    };
    let question = SegmentHints {
        answer_summary: Some("红色".into()),
        question_source: Some("Planner".into()),
        ..SegmentHints::default()
    };
    let tool = SegmentHints {
        tool: Some(ToolHint {
            title: "画一只猫".into(),
            explore: false,
            deliverable: true,
        }),
        ..SegmentHints::default()
    };
    let failed = SegmentHints {
        failed: true,
        ..SegmentHints::default()
    };
    let text = SegmentHints {
        text: Some("表格版".into()),
        ..SegmentHints::default()
    };
    let approval = SegmentHints {
        approval: Some(json!({ "kind": "browser", "url": "https://example.com" })),
        ..SegmentHints::default()
    };
    let pairs = [
        ("n1", notice),
        ("qx", question),
        ("s-c1", tool),
        ("s-r1", failed),
        ("a1", text),
        ("s-ap9", approval),
    ];
    pairs
        .into_iter()
        .map(|(id, hint)| (id.to_owned(), hint))
        .collect()
}

fn thread() -> ThreadInput {
    ThreadInput {
        meta: ThreadMeta {
            id: "t1".into(),
            title: "Hints".into(),
            updated_at: 100,
            is_pinned: false,
            workspace_uuid: Some("w1".into()),
        },
        segments: segments(),
        error_notice: Some(ErrorNotice { can_retry: true }),
        queue: vec![QueueInput {
            id: "qm1".into(),
            content: "later".into(),
        }],
        folder_id: Some("f1".into()),
        setting: SettingInput {
            model_key: Some("model-a".into()),
            effort: None,
            mode: "plan".into(),
        },
        safety: SafetyInput {
            level: json!("strict"),
            ..SafetyInput::default()
        },
        harness: Some(HarnessInput {
            plan_id: "plan-1".into(),
            revision: 2,
            todo: Some("  step two  ".into()),
        }),
        hints: hints(),
        ..ThreadInput::default()
    }
}

fn input() -> BridgeInput {
    let folder = MobileFolder {
        id: "f1".into(),
        name: "Inbox".into(),
        icon: "folder".into(),
        color: "blue".into(),
        pinned: true,
    };
    let project = ProjectInput {
        id: "w1".into(),
        name: "W".into(),
        pinned: false,
        kind: None,
        archived: false,
        folders: vec![folder],
    };
    let decision = json!({
        "id": "d:z1",
        "conversation_id": "t1",
        "conversation_title": "Hints",
        "created_at": 1,
        "title": "Go?",
        "kind": "question",
        "questions": [],
        "options": [],
        "answerable": true,
        "decision": { "no": 1 }
    });
    BridgeInput {
        now: 5000,
        online: vec!["p1".into()],
        threads: vec![thread()],
        needs: vec![NeedInput { need: decision }],
        projects: vec![project],
        card_timeouts: CardTimeouts {
            loaded: true,
            untimed: vec!["browser".into()],
            confirmed_untimed: Vec::new(),
            released_at: HashMap::new(),
        },
        ..BridgeInput::default()
    }
}

fn by_id<'a>(items: &'a Value, id: &str) -> &'a Value {
    let mut all = items.as_array().into_iter().flatten();
    let found = all.find(|item| item["id"] == id);
    found.unwrap_or_else(|| panic!("no item {id} in {}", pretty(items)))
}

#[test]
fn snapshot_uses_hints_and_typed_inputs() {
    let input = input();
    let mut state = BridgeState::default();
    let out = view::project(&mut state, &input);
    let snapshot = out.iter().find(|o| o.frame.kind == SNAPSHOT);
    let snapshot = snapshot.expect("snapshot for p1");
    assert_eq!(snapshot.device.as_deref(), Some("p1"));
    let body = &snapshot.frame.body;
    assert_eq!(body["projects"][0]["count"], 1);
    assert_eq!(body["projects"][0]["folders"][0]["pinned"], true);
    let conv = &body["conversations"][0];
    assert_eq!(conv["folder_id"], "f1");
    assert_eq!(conv["status"], "failed");
    assert_eq!(conv["waiting"], true);
    assert_eq!(conv["ask"], "next");
    assert_eq!(conv["mode"], "plan");
    assert_eq!(conv["model_key"], "model-a");
    assert_eq!(conv["thread_safety_level"], "strict");
    assert_eq!(conv["thread_safety_source"], Value::Null);
    let resumable =
        json!({ "kind": "harness", "plan_id": "plan-1", "revision": 2, "todo": "step two" });
    assert_eq!(conv["resumable"], resumable);
    assert_eq!(conv["queued"], json!([{ "id": "qm1", "text": "later" }]));
    let approval = by_id(&body["needs"], "a:ap9");
    let detail = json!({ "kind": "browser", "url": "https://example.com" });
    assert_eq!(approval["approval"], detail);
    assert_eq!(approval["untimed"], true);
    assert_eq!(approval["expires_at"], Value::Null);
    assert_eq!(approval["timeout_category"], "browser");
    assert_eq!(by_id(&body["needs"], "d:z1")["title"], "Go?");
    assert_eq!(view::next_deadline(&state, input.now), None);
}

#[test]
fn messages_use_hints() {
    let input = input();
    let mut state = BridgeState::default();
    let frame = view::conversation_messages(&mut state, &input, "t1").expect("t1 exists");
    let messages = &frame.body["messages"];
    let notice = json!({
        "id": "n1",
        "is_user": false,
        "kind": "notice",
        "text": "已唤醒",
        "notice": { "kind": "wake" }
    });
    assert_eq!(by_id(messages, "n1"), &notice);
    let question = &by_id(messages, "qh:qx")["question"];
    assert_eq!(question["state"], "answered");
    assert_eq!(question["answer"], "红色");
    assert_eq!(question["source"], "Planner");
    let items = json!([{ "question": "Color?", "options": ["red"] }]);
    assert_eq!(question["items"], items);
    let tool = by_id(messages, "tool:c1");
    assert_eq!(tool["name"], "image_gen");
    assert_eq!(tool["status"], "failed");
    assert_eq!(tool["deliverable"], true);
    assert_eq!(tool["title"], "画一只猫");
    assert_eq!(by_id(messages, "a1")["text"], "表格版");
    assert!(view::conversation_messages(&mut state, &input, "missing").is_none());
    let thread = &input.threads[0];
    let empty = Some((String::new(), false));
    assert_eq!(view::thinking_text(thread, "a1"), empty);
    assert_eq!(view::thinking_text(thread, "missing"), None);
}
