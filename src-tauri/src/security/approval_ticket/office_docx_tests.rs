//! docx 逐次审批票据：没批准就拦；批准后只能用一次；对话 / 路径 / ChangeSet 任一不同都拒并作废；
//! 拒绝、过期、撤销、编号格式与作用域。

use super::*;
use serde_json::json;

const THREAD: &str = "thread-a";
const APPROVAL: &str = "thread-a:office:call-1";
const PATH: &str = "C:/work/report.docx";
const NOW: i64 = 1_000;

fn change_set(comment_id: &str) -> OfficeChangeSet {
    serde_json::from_value(json!({
        "doc_kind": "docx",
        "ops": [{"kind": "docx_delete_comment", "comment_id": comment_id}],
    }))
    .expect("change set parses")
}

fn binding(comment_id: &str) -> DocxTicketBinding {
    DocxTicketBinding {
        thread_id: THREAD.to_owned(),
        path: PATH.to_owned(),
        change_set_sha256: change_set_digest(&change_set(comment_id)),
    }
}

fn approved_store() -> DocxTicketStore {
    let store = DocxTicketStore::default();
    store
        .register(APPROVAL, binding("3"), NOW)
        .expect("register");
    store.resolve(APPROVAL, true, NOW + 1).expect("resolve");
    store
}

#[test]
fn unanswered_ticket_is_pending_and_unknown_id_is_missing() {
    let store = DocxTicketStore::default();
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), NOW),
        Err(reasons::MISSING)
    );
    store.register(APPROVAL, binding("3"), NOW).unwrap();
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), NOW + 1),
        Err(reasons::PENDING)
    );
}

#[test]
fn approved_ticket_is_consumed_exactly_once() {
    let store = approved_store();
    assert_eq!(store.consume(APPROVAL, &binding("3"), NOW + 2), Ok(()));
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), NOW + 3),
        Err(reasons::REPLAYED)
    );
}

#[test]
fn any_binding_difference_is_rejected_and_burns_the_ticket() {
    let other_thread = DocxTicketBinding {
        thread_id: "thread-b".to_owned(),
        ..binding("3")
    };
    let other_path = DocxTicketBinding {
        path: "C:/work/other.docx".to_owned(),
        ..binding("3")
    };
    for (wrong, reason) in [
        (other_thread, reasons::THREAD_MISMATCH),
        (other_path, reasons::PATH_MISMATCH),
        (binding("4"), reasons::CHANGE_SET_MISMATCH),
    ] {
        let store = approved_store();
        assert_eq!(store.consume(APPROVAL, &wrong, NOW + 2), Err(reason));
        // 核对失败后，原样的批次也不能再用这张票据。
        assert_eq!(
            store.consume(APPROVAL, &binding("3"), NOW + 3),
            Err(reasons::REPLAYED)
        );
    }
}

#[test]
fn denied_ticket_never_passes_and_cannot_be_reanswered() {
    let store = DocxTicketStore::default();
    store.register(APPROVAL, binding("3"), NOW).unwrap();
    store.resolve(APPROVAL, false, NOW + 1).unwrap();
    assert_eq!(
        store.resolve(APPROVAL, true, NOW + 2),
        Err(reasons::REPLAYED)
    );
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), NOW + 3),
        Err(reasons::DENIED)
    );
}

#[test]
fn expired_ticket_is_rejected_and_cannot_be_answered() {
    let store = approved_store();
    let late = NOW + TICKET_TTL_SECS + 1;
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), late),
        Err(reasons::EXPIRED)
    );
    let pending = DocxTicketStore::default();
    pending.register(APPROVAL, binding("3"), NOW).unwrap();
    assert_eq!(pending.resolve(APPROVAL, true, late), Err(reasons::MISSING));
}

#[test]
fn revoked_ticket_is_replayed_and_duplicates_are_refused() {
    let store = approved_store();
    assert_eq!(
        store.register(APPROVAL, binding("3"), NOW + 1),
        Err(reasons::DUPLICATE)
    );
    store.revoke(APPROVAL);
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), NOW + 2),
        Err(reasons::REPLAYED)
    );
    store.clear();
    assert_eq!(
        store.consume(APPROVAL, &binding("3"), NOW + 2),
        Err(reasons::MISSING)
    );
}

#[test]
fn approval_id_format_and_scope_are_checked() {
    assert_eq!(validate_approval_id(APPROVAL, THREAD), Ok(()));
    let subagent = "subagent-thread-a:operator:w1:office:call-9";
    assert_eq!(validate_approval_id(subagent, THREAD), Ok(()));
    for bad in [
        "thread-a:shell:call-1",
        "thread-a:office:",
        ":office:call-1",
        "call-1",
    ] {
        assert_eq!(
            validate_approval_id(bad, THREAD),
            Err(reasons::INVALID),
            "{bad}"
        );
    }
    assert_eq!(
        validate_approval_id("thread-b:office:call-1", THREAD),
        Err(reasons::SCOPE_MISMATCH)
    );
    assert_eq!(
        validate_approval_id(APPROVAL, " "),
        Err(reasons::SCOPE_MISMATCH)
    );
    let store = DocxTicketStore::default();
    let foreign = DocxTicketBinding {
        thread_id: "thread-b".to_owned(),
        ..binding("3")
    };
    assert_eq!(
        store.register(APPROVAL, foreign, NOW),
        Err(reasons::SCOPE_MISMATCH)
    );
}

#[test]
fn digest_is_stable_and_sensitive_to_ops() {
    assert_eq!(
        change_set_digest(&change_set("3")),
        change_set_digest(&change_set("3"))
    );
    assert_ne!(
        change_set_digest(&change_set("3")),
        change_set_digest(&change_set("4"))
    );
    assert_eq!(change_set_digest(&change_set("3")).len(), 64);
}
