use std::sync::Mutex;

use serde_json::{json, Value};

use super::*;

fn question(spec: Value) -> Value {
    json!({ "id": "q1", "input_kind": "task_dispatch_confirm", "task_dispatch": spec })
}

fn base() -> Value {
    question(json!({
        "title": "  写周报  ",
        "description": "d",
        "acceptance": "a",
        "due_at": 1_700_000_000_000_i64,
        "priority": 2,
        "thread_id": "t1",
        "colleagues": [
            { "name": " 张三 ", "user_uuid": " u1 " },
            { "name": "", "user_uuid": "" },
            "not an object",
            { "name": "李四", "user_uuid": "u2", "extra": true },
        ],
        "unknown": { "x": 1 },
    }))
}

#[test]
fn parses_and_normalizes_the_card() {
    let spec = plan(&base(), &Value::Null).unwrap();
    assert_eq!(spec.title, "写周报");
    assert_eq!(spec.due_at, Some(1_700_000_000_000));
    assert_eq!(spec.priority, Some(2));
    assert_eq!(
        spec.colleagues,
        vec![
            Colleague {
                name: "张三".into(),
                user_uuid: "u1".into()
            },
            Colleague {
                name: "李四".into(),
                user_uuid: "u2".into()
            },
        ]
    );
}

#[test]
fn non_integer_numbers_count_as_missing() {
    let spec = plan(
        &question(json!({
            "title": "t", "due_at": "tomorrow", "priority": 1.5,
            "colleagues": [{ "name": "a", "user_uuid": "u" }],
        })),
        &Value::Null,
    )
    .unwrap();
    assert_eq!(spec.due_at, None);
    assert_eq!(spec.priority, None);
}

#[test]
fn keeps_at_most_ten_colleagues() {
    let many: Vec<Value> = (0..15)
        .map(|n| json!({ "name": format!("c{n}"), "user_uuid": format!("u{n}") }))
        .collect();
    let spec = plan(
        &question(json!({ "title": "t", "colleagues": many })),
        &Value::Null,
    )
    .unwrap();
    assert_eq!(spec.colleagues.len(), COLLEAGUES_MAX);
}

#[test]
fn rejects_empty_title_and_no_colleagues() {
    let no_title = question(json!({ "title": "  ", "colleagues": [{ "user_uuid": "u" }] }));
    assert_eq!(
        plan(&no_title, &Value::Null),
        Err(Refusal::FieldsInvalid("title".into()))
    );
    let nobody = question(json!({ "title": "t", "colleagues": [] }));
    assert_eq!(
        plan(&nobody, &Value::Null),
        Err(Refusal::FieldsInvalid("colleagues".into()))
    );
    assert_eq!(
        plan(&json!({ "id": "q1" }), &Value::Null),
        Err(Refusal::FieldsInvalid("task_dispatch".into()))
    );
}

#[test]
fn names_without_uuid_must_be_resolved_by_edits() {
    let card = question(json!({ "title": "t", "colleagues": [{ "name": "王五" }] }));
    assert_eq!(
        plan(&card, &Value::Null),
        Err(Refusal::RecipientsUnresolved(vec!["王五".into()]))
    );
    assert_eq!(view(&card).unwrap()["unresolved"], json!(["王五"]));
    let edits =
        json!({ "colleagues": [{ "name": "王五", "user_uuid": "u5" }], "title": " 新标题 " });
    let spec = plan(&card, &edits).unwrap();
    assert_eq!(spec.colleagues[0].user_uuid, "u5");
    assert_eq!(spec.title, "新标题");
}

#[test]
fn edits_must_have_the_right_types() {
    for edits in [
        json!({ "title": 3 }),
        json!({ "due_at": "x" }),
        json!({ "colleagues": {} }),
        json!("edits"),
    ] {
        assert!(matches!(
            plan(&base(), &edits),
            Err(Refusal::FieldsInvalid(_))
        ));
    }
    let cleared = plan(&base(), &json!({ "due_at": null })).unwrap();
    assert_eq!(cleared.due_at, None);
    assert!(matches!(
        plan(&base(), &json!({ "priority": 5_000_000_000_i64 })),
        Err(Refusal::FieldsInvalid(_))
    ));
}

#[test]
fn receipt_keys_follow_the_desktop_order() {
    let text = receipt_text(&[
        Receipt {
            name: "a".into(),
            dispatched: true,
            issue_id: Some("i1".into()),
            code: None,
        },
        Receipt {
            name: "b".into(),
            dispatched: false,
            issue_id: None,
            code: Some("E".into()),
        },
    ]);
    assert_eq!(
        text,
        r#"[{"name":"a","result":"dispatched","issue_id":"i1"},{"name":"b","result":"failed","code":"E"}]"#
    );
}

/// 假的建任务 / 派出：按名字决定哪一步失败，记下调用次数。
#[derive(Default)]
struct FakeOps {
    calls: Mutex<Vec<String>>,
}

impl DispatchOps for FakeOps {
    async fn create(&self, _spec: &DispatchSpec) -> Result<String, String> {
        let mut calls = self.calls.lock().unwrap();
        calls.push("create".into());
        Ok(format!("issue{}", calls.len()))
    }

    async fn assign(
        &self,
        issue_id: &str,
        colleague: &Colleague,
        _due_at: Option<i64>,
    ) -> Result<(), String> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("assign {issue_id}"));
        match colleague.name.as_str() {
            "坏" => Err(String::new()),
            "拒" => Err("ISSUE_COLLEAGUE_DISABLED".into()),
            _ => Ok(()),
        }
    }
}

#[tokio::test]
async fn one_failure_does_not_stop_the_rest() {
    let card = question(json!({ "title": "t", "colleagues": [
        { "name": "坏", "user_uuid": "u1" },
        { "name": "拒", "user_uuid": "u2" },
        { "name": "好", "user_uuid": "u3" },
    ] }));
    let spec = plan(&card, &Value::Null).unwrap();
    let ops = FakeOps::default();
    let receipts = run(&ops, &spec).await;
    assert_eq!(ops.calls.lock().unwrap().len(), 6);
    assert_eq!(receipts[0].code.as_deref(), Some(DISPATCH_FAILED_CODE));
    assert_eq!(receipts[0].issue_id.as_deref(), Some("issue1"));
    assert_eq!(
        receipts[1].code.as_deref(),
        Some("ISSUE_COLLEAGUE_DISABLED")
    );
    assert!(receipts[2].dispatched);
}
