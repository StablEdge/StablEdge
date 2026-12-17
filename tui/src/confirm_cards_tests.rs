use super::flow::{confirm_card_key, Act};
use super::*;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn host(caps: &[&str]) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": caps}}))
}

const ALL_CAPS: [&str; 3] = [
    host_info::QUESTION_CONFIRM,
    host_info::QUESTION_CONFIRM_TASK_DISPATCH,
    host_info::QUESTION_CONFIRM_TASK_ACTION,
];

fn dispatch_view() -> Value {
    json!({
        "question_id": "Q1", "sub_id": "q1", "kind": "task_dispatch", "state": "open", "marker": "",
        "card": {
            "title": "写周报", "description": "", "acceptance": null, "due_at": null, "priority": 2,
            "colleagues": [{"name": "张三", "user_uuid": "u1"}, {"name": "李四", "user_uuid": ""}],
            "unresolved": ["李四"], "colleagues_max": 20,
        },
    })
}

fn action_view() -> Value {
    json!({
        "question_id": "Q1", "sub_id": "q2", "kind": "task_action", "state": "open",
        "card": {
            "action": "decline", "preview": {"title": "周报", "from": "张三", "due_at": ""},
            "message": {"field": "reason", "max": 200, "required": true, "text": "忙"},
        },
    })
}

fn open(view: &Value) -> Box<ConfirmCard> {
    match ConfirmCard::from_view(view) {
        View::Open(card) => card,
        View::Resolved(marker) => panic!("应当开着，却已处理：{marker}"),
    }
}

fn error(code: &str, extra: Value) -> RemoteError {
    RemoteError {
        code: code.to_owned(),
        message: "host says".to_owned(),
        extra: Box::new(extra),
        ..RemoteError::default()
    }
}

#[test]
fn sub_id_prefers_id_then_question_id_then_position() {
    assert_eq!(sub_id(&json!({"id": "a", "question_id": "b"}), 0), "a");
    assert_eq!(sub_id(&json!({"question_id": "b"}), 0), "b");
    assert_eq!(sub_id(&json!({"id": ""}), 1), "q2");
}

#[test]
fn confirmable_needs_every_capability_and_every_question() {
    let dispatch = json!({"input_kind": "task_dispatch_confirm"});
    let action = json!({"input_kind": "task_action_confirm"});
    let share = json!({"input_kind": "share_confirm"});
    let full = host(&ALL_CAPS);
    assert!(all_confirmable(&full, &[dispatch.clone(), action.clone()]));
    assert!(!all_confirmable(&full, &[]));
    assert!(
        !all_confirmable(&full, &[dispatch.clone(), share.clone()]),
        "宿主没列转发卡时，混了转发卡走代答"
    );
    let mut with_share = ALL_CAPS.to_vec();
    with_share.push(host_info::QUESTION_CONFIRM_SHARE);
    assert_eq!(
        all_confirmable(&host(&with_share), &[dispatch.clone(), share]),
        cfg!(not(feature = "me")),
        "团队版：宿主列了 question.confirm.share 时转发卡也在终端确认；Me 没有转发卡，照旧走代答"
    );
    let no_kind = host(&[host_info::QUESTION_CONFIRM]);
    assert!(!all_confirmable(&no_kind, std::slice::from_ref(&dispatch)));
    let no_method = host(&[host_info::QUESTION_CONFIRM_TASK_DISPATCH]);
    assert!(!all_confirmable(
        &no_method,
        std::slice::from_ref(&dispatch)
    ));
    let old_host = HostInfo::parse(&json!({}));
    assert!(
        !all_confirmable(&old_host, &[dispatch]),
        "没报清单的旧宿主当没有"
    );
}

#[test]
fn from_view_reads_open_in_flight_and_resolved() {
    let card = open(&dispatch_view());
    assert!(card.is_dispatch() && !card.busy);
    let keys: Vec<&str> = card.fields.iter().map(|f| f.key.as_str()).collect();
    assert_eq!(
        keys,
        [
            "title",
            "description",
            "acceptance",
            "due_at",
            "priority",
            "张三",
            "李四"
        ]
    );
    assert_eq!(card.fields[4].value, "2");
    let mut busy = dispatch_view();
    busy["state"] = json!("in_flight");
    assert!(open(&busy).busy);
    let done = json!({"state": "resolved", "marker": "task_dispatch_done"});
    assert!(
        matches!(ConfirmCard::from_view(&done), View::Resolved(m) if m == "task_dispatch_done")
    );
    let action = open(&action_view());
    assert_eq!(action.fields.len(), 1);
    assert_eq!(action.fields[0].value, "忙");
}

#[test]
fn edits_carry_only_changed_fields_with_original_types() {
    let mut card = open(&dispatch_view());
    assert_eq!(card.edits(), json!({}));
    card.fields[0].value.push('!');
    card.fields[4].value = "3".to_owned();
    card.fields[2].value = "能交".to_owned();
    assert_eq!(
        card.edits(),
        json!({"title": "写周报!", "priority": 3, "acceptance": "能交"})
    );
    card.fields[4].value.clear();
    assert_eq!(card.edits()["priority"], Value::Null, "清空数字发 null");
}

#[test]
fn colleague_edits_send_the_whole_list() {
    let mut card = open(&dispatch_view());
    card.fields[6].value = "u2".to_owned();
    assert_eq!(
        card.edits()["colleagues"],
        json!([{"name": "张三", "user_uuid": "u1"}, {"name": "李四", "user_uuid": "u2"}])
    );
    let mut card = open(&dispatch_view());
    card.focus = 5;
    assert!(card.remove_colleague());
    assert_eq!(
        card.edits()["colleagues"],
        json!([{"name": "李四", "user_uuid": ""}])
    );
    card.focus = 0;
    assert!(!card.remove_colleague(), "不是同事行不能删");
}

#[test]
fn action_message_edit_goes_to_message() {
    let mut card = open(&action_view());
    card.fields[0].value = "这周忙".to_owned();
    assert_eq!(card.edits(), json!({"message": "这周忙"}));
    card.focus_field("reason");
    assert_eq!(card.focus, 0, "宿主按 message.field 指出留言栏");
}

#[test]
fn every_error_code_has_a_next_step() {
    let none = Value::Null;
    let cases = [
        (codes::NOT_FOUND, none.clone(), false),
        (codes::UNSUPPORTED_KIND, none.clone(), false),
        (codes::BUSY, none.clone(), false),
        (
            codes::ALREADY_RESOLVED,
            json!({"marker": "task_dispatch_done"}),
            false,
        ),
        (codes::BUSY_PHONE, none.clone(), false),
        (codes::FIELDS_INVALID, json!({"field": "due_at"}), false),
        (codes::SCOPE_CHANGED, none.clone(), false),
        (
            codes::RECIPIENTS_UNRESOLVED,
            json!({"unresolved": ["李四"]}),
            false,
        ),
        (codes::ANSWER_LATE, json!({"receipt": "R-1"}), false),
    ];
    let mut got = Vec::new();
    for (code, extra, cancelling) in cases {
        got.push(after_error(&error(code, extra), cancelling));
    }
    assert!(matches!(got[0], Next::Close(_)));
    assert!(matches!(got[1], Next::Keep(_)));
    assert!(matches!(got[2], Next::StayBusy(_)));
    assert!(matches!(&got[3], Next::Close(t) if t.contains("task_dispatch_done")));
    assert!(matches!(got[4], Next::Keep(_)));
    assert!(matches!(&got[5], Next::Field { field, .. } if field == "due_at"));
    assert!(matches!(got[6], Next::Reprepare(_)));
    assert!(matches!(&got[7], Next::Unresolved { names, .. } if names == &["李四"]));
    assert!(matches!(&got[8], Next::Close(t) if t.contains("R-1")));
    for next in &got {
        let line = match next {
            Next::Close(l) | Next::Keep(l) | Next::StayBusy(l) | Next::Reprepare(l) => l,
            Next::Field { text, .. } | Next::Unresolved { text, .. } => text,
        };
        assert!(!line.starts_with("tui:"), "每个错误码都有本端文案：{line}");
    }
}

#[test]
fn scope_change_while_cancelling_just_closes() {
    let next = after_error(&error(codes::SCOPE_CHANGED, Value::Null), true);
    assert!(matches!(next, Next::Close(_)));
    let unknown = after_error(&error("SOMETHING_ELSE", Value::Null), false);
    assert_eq!(unknown, Next::Keep("host says".to_owned()));
}

#[test]
fn outcome_shows_failed_receipt_as_warning() {
    let failed = json!({"marker": "task_action_failed", "receipt": "ISSUE_GONE: 任务不在了", "accepted": true});
    let (warn, line) = outcome_line(&failed);
    assert!(warn && line.contains("ISSUE_GONE"));
    let late = json!({"marker": "task_dispatch_done", "receipt": "R-2", "accepted": false});
    assert!(outcome_line(&late).0);
    let cancelled = json!({"marker": "task_action_cancelled", "accepted": true});
    assert_eq!(
        outcome_line(&cancelled),
        (false, t!("tui:confirm.cancelled"))
    );
    let done = json!({"marker": "task_dispatch_done", "receipt": "R-3", "accepted": true});
    let (warn, line) = outcome_line(&done);
    assert!(!warn && line.contains("R-3"));
}

#[test]
fn keys_edit_move_remove_and_decide() {
    let mut card = open(&dispatch_view());
    assert_eq!(
        confirm_card_key(&mut card, key(KeyCode::Char('!'))),
        (true, Act::Nothing)
    );
    assert_eq!(card.fields[0].value, "写周报!");
    confirm_card_key(&mut card, key(KeyCode::Backspace));
    assert_eq!(card.fields[0].value, "写周报");
    for _ in 0..5 {
        confirm_card_key(&mut card, key(KeyCode::Down));
    }
    let ctrl_d = KeyEvent::new(KeyCode::Char('d'), KeyModifiers::CONTROL);
    assert_eq!(confirm_card_key(&mut card, ctrl_d), (true, Act::Nothing));
    assert_eq!(card.fields.len(), 6);
    for _ in 0..3 {
        confirm_card_key(&mut card, key(KeyCode::Tab));
    }
    assert!(card.on_buttons());
    assert_eq!(
        confirm_card_key(&mut card, key(KeyCode::Enter)),
        (true, Act::Send(fields::DECISION_CONFIRM))
    );
    confirm_card_key(&mut card, key(KeyCode::Right));
    assert_eq!(
        confirm_card_key(&mut card, key(KeyCode::Enter)),
        (true, Act::Send(fields::DECISION_CANCEL))
    );
}

#[test]
fn busy_card_only_refreshes() {
    let mut card = open(&dispatch_view());
    card.busy = true;
    assert_eq!(
        confirm_card_key(&mut card, key(KeyCode::Char('x'))),
        (false, Act::Nothing)
    );
    assert_eq!(
        confirm_card_key(&mut card, key(KeyCode::Enter)),
        (true, Act::Refresh)
    );
    assert!(!card.paste("x"));
    card.busy = false;
    assert!(card.paste("a\nb"));
    assert_eq!(card.fields[0].value, "写周报ab");
}
