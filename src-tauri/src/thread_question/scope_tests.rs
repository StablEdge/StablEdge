//! 适用范围只认主从关联（`scope::is_linked`）：`question_scope` 的判定结果，以及历史上
//! 「自成一组」的旧记录在新规则下的去向。

use super::tests::{ask_ok, code, input, link, setup, NOW, SUBAGENT};
use super::*;
use crate::thread_question::constants::{
    SCOPE_REASON_LINKED, SCOPE_REASON_NONE, SOURCE_KIND_SLAVE_AGENT,
};
use crate::thread_question::scope::question_scope;

#[test]
fn legacy_self_group_questions_stay_when_the_thread_becomes_a_slave() {
    let (_dir, conn) = setup();
    // 历史上「自成一组」的记录：新规则下写不进来，直接改库模拟（不迁移，只是不再显示）。
    let old = ask_ok(&conn, "m", "t1");
    conn.execute(
        "UPDATE thread_question SET master_thread_id = 'p', source_thread_id = 'p', \
         answer_to_thread_id = 'p' WHERE id = ?1",
        [&old.id],
    )
    .unwrap();
    assert_eq!(
        code(ask(&conn, "p", &input("t0"), NOW)),
        codes::QUESTION_NOT_ELIGIBLE
    );
    link(&conn, "p", "m");
    let new = ask_ok(&conn, "p", "t2");
    assert_eq!(new.master_thread_id, "m");
    assert_eq!(new.source_kind, SOURCE_KIND_SLAVE_AGENT);
    assert_eq!(new.answer_to_thread_id, "p");
    let kept = store::get(&conn, &old.id).unwrap().unwrap();
    assert_eq!(kept.master_thread_id, "p", "旧问题不迁移");
    let (master, open) = list(&conn, "p", None).unwrap();
    assert_eq!(master, "m");
    assert_eq!(
        open.iter().map(|q| q.id.as_str()).collect::<Vec<_>>(),
        [new.id.as_str()]
    );
    assert!(resolve(&conn, "p", &old.id, "旧组的问题仍归自己", NOW).is_ok());
}

#[test]
fn question_scope_reasons() {
    let (_dir, conn) = setup();
    for (thread, eligible, reason) in [
        ("m", true, SCOPE_REASON_LINKED),
        ("s", true, SCOPE_REASON_LINKED),
        ("m2", true, SCOPE_REASON_LINKED),
        ("s2", true, SCOPE_REASON_LINKED),
        ("p", false, SCOPE_REASON_NONE),
        ("none", false, SCOPE_REASON_NONE),
        ("gone", false, SCOPE_REASON_NONE),
        ("hidden", false, SCOPE_REASON_NONE),
        (SUBAGENT, false, SCOPE_REASON_NONE),
    ] {
        let scope = question_scope(&conn, thread).unwrap();
        assert_eq!(
            (scope.eligible, scope.reason.as_str()),
            (eligible, reason),
            "{thread}"
        );
    }
    let json = serde_json::to_value(question_scope(&conn, "none").unwrap()).unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "eligible": false, "reason": "none" })
    );
}
