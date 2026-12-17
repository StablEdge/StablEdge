use super::*;
use crate::commands::task_storage::types::TaskTrigger;
use crate::task_engine::codes::TASK_ENGINE_RUN_NOT_FOUND;
use crate::tui_bridge::protocol::task_review;

#[test]
fn handles_exactly_the_six_methods_and_not_review() {
    for method in HANDLED {
        assert!(handles(method));
    }
    assert!(!handles(task_review::methods::TASK_REVIEW_LIST));
    assert!(!handles(task_review::methods::TASK_REVIEW_DECIDE));
    assert!(!handles("task."));
}

#[test]
fn limit_defaults_caps_and_rejects_bad_values() {
    assert_eq!(limit_of(&json!({})).unwrap(), MAX_RUNS);
    assert_eq!(limit_of(&json!({ fields::LIMIT: 5 })).unwrap(), 5);
    assert_eq!(
        limit_of(&json!({ fields::LIMIT: MAX_RUNS + 1 })).unwrap(),
        MAX_RUNS
    );
    for bad in [json!(0), json!(-1), json!("5")] {
        let error = limit_of(&json!({ fields::LIMIT: bad })).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST);
    }
}

#[test]
fn start_inputs_and_wait_must_have_the_right_types() {
    assert!(start_inputs(&json!({})).unwrap().is_empty());
    let given = start_inputs(&json!({ fields::START_INPUTS: {"q": 1} })).unwrap();
    assert_eq!(given["q"], 1);
    assert!(start_inputs(&json!({ fields::START_INPUTS: [1] })).is_err());
    assert!(!optional_bool(&json!({}), fields::WAIT).unwrap());
    assert!(optional_bool(&json!({ fields::WAIT: true }), fields::WAIT).unwrap());
    assert!(optional_bool(&json!({ fields::WAIT: "yes" }), fields::WAIT).is_err());
}

#[test]
fn window_open_is_busy_with_a_reason_and_a_key() {
    let error = window_open();
    assert_eq!(error.code, TASK_ENGINE_BUSY);
    assert_eq!(error.detail.message_key.as_deref(), Some(keys::WINDOW_OPEN));
    assert_eq!(error.detail.extra[fields::REASON], reasons::WINDOW_OPEN);
    assert_ne!(error.message, keys::WINDOW_OPEN);
}

#[tokio::test]
async fn run_and_cancel_check_params_first() {
    let missing = dispatch(methods::TASK_RUN, &json!({})).await.unwrap_err();
    assert_eq!(missing.code, codes::BAD_REQUEST);
    let unknown = dispatch(methods::TASK_CANCEL, &json!({ fields::RUN_ID: "r-none" }))
        .await
        .unwrap_err();
    assert_eq!(unknown.code, TASK_ENGINE_RUN_NOT_FOUND);
}

#[test]
fn active_rows_use_wire_field_names() {
    let rows = active_json(&[ActiveRun {
        run_id: "r1".into(),
        task_id: "t1".into(),
        trigger: TaskTrigger::Manual,
        started_at: "2026-11-30T08:00:00+00:00".into(),
    }]);
    assert_eq!(rows[0][fields::RUN_ID], "r1");
    assert_eq!(rows[0][fields::TASK_ID], "t1");
    assert_eq!(rows[0][fields::TRIGGER], "manual");
    assert_eq!(rows[0][fields::STARTED_AT], "2026-11-30T08:00:00+00:00");
}
