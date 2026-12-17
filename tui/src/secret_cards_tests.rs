use super::route::secret_key;
use super::*;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::json;

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn typed(card: &mut SecretCard, text: &str) {
    for c in text.chars() {
        secret_key(card, key(KeyCode::Char(c)));
    }
}

fn env_card() -> SecretCard {
    let spec = json!({
        "id": "k1", "input_kind": "secret_env", "question": "需要两个变量",
        "names": ["DEMO_A", "DEMO_B"], "existing": ["DEMO_B"], "group": "demo",
    });
    SecretCard::new("Q1", &spec).expect("密钥卡")
}

fn credential_card() -> SecretCard {
    let spec = json!({"id": "c1", "input_kind": "credential", "domain": "example.test"});
    SecretCard::new("Q1", &spec).expect("凭据卡")
}

fn remote(code: &str, extra: Value) -> RemoteError {
    RemoteError {
        code: code.to_owned(),
        message: "x".to_owned(),
        extra: Box::new(extra),
        ..RemoteError::default()
    }
}

#[test]
fn parses_all_six_kinds_and_nothing_else() {
    for (input_kind, kind) in KINDS {
        assert_eq!(Kind::parse(input_kind), Some(kind));
    }
    assert_eq!(Kind::parse("share_confirm"), None);
    assert_eq!(Kind::parse("task_dispatch_confirm"), None);
    assert_eq!(Kind::parse(""), None);
    assert!(SecretCard::new("Q", &json!({"input_kind": "text"})).is_none());
}

#[test]
fn builds_inputs_per_kind() {
    let env = env_card();
    let named: Vec<&str> = env.inputs.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(named, ["DEMO_A", "DEMO_B", GROUP]);
    assert!(!env.inputs[0].overwrite && env.inputs[1].overwrite);
    assert_eq!(env.group(), Some("demo"));
    let cred = credential_card();
    assert!(!cred.inputs[0].masked && cred.inputs[1].masked);
    let grant = SecretCard::new(
        "Q",
        &json!({"id": "g", "input_kind": "secret_env_token_grant"}),
    );
    assert!(grant.expect("授权卡").on_buttons());
}

#[test]
fn credential_params_carry_both_fields() {
    let mut card = credential_card();
    typed(&mut card, " someone ");
    secret_key(&mut card, key(KeyCode::Down));
    typed(&mut card, "pw-for-test ");
    let params = card.params(actions::SAVE);
    assert_eq!(params["username"], "someone");
    assert_eq!(params["password"], "pw-for-test ", "密码不裁空格");
    assert_eq!(params["sub_id"], "c1");
    assert_eq!(params["action"], "save");
}

#[test]
fn env_params_carry_values_and_group() {
    let mut card = env_card();
    typed(&mut card, "value-a");
    secret_key(&mut card, key(KeyCode::Down));
    typed(&mut card, "value-b");
    let params = card.params(actions::SAVE);
    assert_eq!(
        params["values"],
        json!({"DEMO_A": "value-a", "DEMO_B": "value-b"})
    );
    assert_eq!(params["group"], "demo");
    let check = card.params(actions::CHECK_GROUP);
    assert_eq!(check["group"], "demo");
    assert!(check.get("values").is_none(), "预检不带值");
}

#[test]
fn decline_and_delete_carry_no_values() {
    let mut card = env_card();
    typed(&mut card, "value-a");
    for action in [actions::DECLINE, actions::DELETE, actions::ALLOW] {
        let params = card.params(action);
        assert!(params.get("values").is_none() && params.get("group").is_none());
        assert!(!params.to_string().contains("value-a"));
    }
}

#[test]
fn maps_failures_by_code() {
    let close = failure(&remote(codes::SECRET_QUESTION_NOT_FOUND, Value::Null));
    assert!(matches!(close, Failure::Close(_)));
    let decline = failure(&remote(codes::SECRET_SCOPE_CHANGED, Value::Null));
    assert!(matches!(decline, Failure::Decline(_)));
    let field = failure(&remote(
        codes::SECRET_FIELDS_INVALID,
        json!({"field": "DEMO_B"}),
    ));
    assert!(matches!(field, Failure::Field { ref field, .. } if field == "DEMO_B"));
    let other = failure(&remote("SECRET_ENV_GROUP_FULL", Value::Null));
    assert!(matches!(other, Failure::Stay(_)));
}

#[test]
fn group_problem_only_when_it_does_not_fit() {
    assert_eq!(
        group_problem(&json!({"fits": true, "members_after": 2, "max": 8}), "g"),
        None
    );
    assert_eq!(group_problem(&json!({}), "g"), None, "预检没结果不挡");
    let full = group_problem(&json!({"fits": false, "members_after": 9, "max": 8}), "g");
    let full = full.expect("超限");
    assert!(full.contains('9') && full.contains('8'));
}

#[test]
fn keys_move_reveal_and_submit() {
    let mut card = env_card();
    assert_eq!(
        secret_key(&mut card, key(KeyCode::Up)),
        (true, None),
        "顶上再往上不越界"
    );
    let ctrl_r = KeyEvent::new(KeyCode::Char('r'), KeyModifiers::CONTROL);
    assert_eq!(secret_key(&mut card, ctrl_r), (true, None));
    assert!(card.reveal);
    let ctrl_x = KeyEvent::new(KeyCode::Char('x'), KeyModifiers::CONTROL);
    assert_eq!(secret_key(&mut card, ctrl_x), (false, None));
    for _ in 0..5 {
        secret_key(&mut card, key(KeyCode::Tab));
    }
    assert!(card.on_buttons());
    assert_eq!(
        secret_key(&mut card, key(KeyCode::Enter)),
        (true, Some(actions::SAVE))
    );
    secret_key(&mut card, key(KeyCode::Right));
    assert_eq!(
        secret_key(&mut card, key(KeyCode::Enter)),
        (true, Some(actions::DECLINE))
    );
    assert_eq!(
        secret_key(&mut card, key(KeyCode::Char('z'))),
        (false, None)
    );
}

#[test]
fn missing_points_at_first_empty_required_input() {
    let mut card = env_card();
    assert_eq!(card.missing(), Some(0));
    typed(&mut card, "value-a");
    assert_eq!(card.missing(), Some(1));
    card.focus_field("DEMO_B");
    assert_eq!(card.focus, 1);
    card.focus_field("nope");
    assert!(card.on_buttons());
}

#[test]
fn summary_lists_names_never_values() {
    let mut card = env_card();
    typed(&mut card, "value-a");
    let line = card.summary(actions::SAVE);
    assert!(line.contains("DEMO_A") && !line.contains("value-a"));
    let mut cred = credential_card();
    secret_key(&mut cred, key(KeyCode::Down));
    typed(&mut cred, "pw-for-test");
    let line = cred.summary(actions::SAVE);
    assert!(line.contains("example.test") && !line.contains("pw-for-test"));
    assert_eq!(
        card.summary(actions::DECLINE),
        t!("tui:secret.declinedNote")
    );
}

#[test]
fn gui_hint_names_secret_kinds_separately() {
    let secret = json!({"input_kind": "credential", "question": "Q"});
    assert_eq!(
        route::gui_hint(&secret, true),
        t!("tui:secret.hostTooOld", question = "Q")
    );
    // 只有宿主没列 `question.confirm.share` 时转发卡才走到这里（老宿主回退）：列了的话
    // `open_confirm_cards` 先接走（见 `confirm_cards_tests.rs`）。
    let share = json!({"input_kind": "share_confirm", "question": "Q"});
    assert_eq!(
        route::gui_hint(&share, true),
        t!("tui:chat.question.needsGuiUnsupported", question = "Q")
    );
    assert_eq!(
        route::gui_hint(&share, false),
        t!("tui:chat.question.needsGui", question = "Q")
    );
}
