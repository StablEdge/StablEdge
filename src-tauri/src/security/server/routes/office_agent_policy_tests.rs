//! Agent 入口 docx op 准入：三类高风险 op 各自被拒且码正确；混一个就整批拒；其余新 op 与 `tracked` 放行；
//! 拦截只挂在 secure 路由 `docx_save` 上，前端命令 `office_save_docx` 与共用的 `save_docx` 不经过它。

use serde_json::{json, Value};

use super::*;
use crate::office_worker::types::DOCX_AGENT_REVISION_AUTHOR;

fn change_set(ops: Vec<Value>) -> OfficeChangeSet {
    serde_json::from_value(json!({"doc_kind": "docx", "ops": ops})).expect("change set parses")
}

fn high_risk_ops() -> Vec<Value> {
    vec![
        json!({"kind": "docx_accept_all_revisions"}),
        json!({"kind": "docx_reject_all_revisions", "authors": ["Bob"]}),
        json!({"kind": "docx_delete_comment", "comment_id": "3"}),
    ]
}

fn allowed_ops() -> Vec<Value> {
    vec![
        json!({"kind": "docx_replace_paragraph_text", "paragraph_id": "p0", "text": "x"}),
        json!({"kind": "docx_replace_paragraph_text", "paragraph_id": "p0", "text": "y",
            "tracked": {"author": DOCX_AGENT_REVISION_AUTHOR}}),
        json!({"kind": "docx_accept_revision", "key": "rev0", "revision_kind": "ins",
            "author": "Bob", "date": null, "paragraph_id": "p0"}),
        json!({"kind": "docx_reject_revision", "key": "rev1", "revision_kind": "del",
            "author": "Bob", "date": "2026-02-01T10:00:00Z", "paragraph_id": "p1"}),
        json!({"kind": "docx_add_comment", "paragraph_id": "p0", "start": 0, "end": 1,
            "text": "note", "author": DOCX_AGENT_REVISION_AUTHOR}),
        json!({"kind": "docx_reply_comment", "parent_id": "3", "text": "re",
            "author": DOCX_AGENT_REVISION_AUTHOR}),
        json!({"kind": "docx_update_comment", "comment_id": "3", "text": "new"}),
        json!({"kind": "docx_set_comment_done", "comment_id": "3", "done": true}),
    ]
}

#[test]
fn each_high_risk_op_is_rejected_with_approval_code() {
    for op in high_risk_ops() {
        let kind = op["kind"].as_str().unwrap().to_owned();
        let err = check_agent_docx_change_set(&change_set(vec![op]))
            .expect_err("high-risk op must be rejected");
        assert_eq!(err.code, OFFICE_OP_REQUIRES_APPROVAL);
        assert!(err.message.contains(&kind), "message names {kind}");
        // secure 路由把错误映射成 400 的 message，`[CODE]` 前缀要能回到工具结果。
        assert!(err
            .to_string()
            .starts_with("[OFFICE_OP_REQUIRES_APPROVAL] "));
    }
}

#[test]
fn one_high_risk_op_rejects_the_whole_batch() {
    let mut ops = allowed_ops();
    ops.insert(2, json!({"kind": "docx_delete_comment", "comment_id": "1"}));
    ops.push(json!({"kind": "docx_delete_comment", "comment_id": "2"}));
    let set = change_set(ops);
    assert_eq!(
        agent_docx_ops_requiring_approval(&set),
        vec!["docx_delete_comment".to_owned()]
    );
    let err = check_agent_docx_change_set(&set).expect_err("mixed batch must be rejected");
    assert_eq!(err.code, OFFICE_OP_REQUIRES_APPROVAL);
}

#[test]
fn other_new_ops_and_tracked_edits_pass() {
    let set = change_set(allowed_ops());
    assert!(agent_docx_ops_requiring_approval(&set).is_empty());
    assert!(check_agent_docx_change_set(&set).is_ok());
    assert!(check_agent_docx_change_set(&change_set(vec![])).is_ok());
}

#[test]
fn approval_set_lists_exactly_the_three_real_op_kinds() {
    let flagged = agent_docx_ops_requiring_approval(&change_set(high_risk_ops()));
    let expected: Vec<String> = AGENT_APPROVAL_REQUIRED_DOCX_OPS
        .iter()
        .map(|k| (*k).to_owned())
        .collect();
    assert_eq!(flagged, expected);
    assert_eq!(AGENT_APPROVAL_REQUIRED_DOCX_OPS.len(), 3);
}

#[test]
fn approval_code_is_mirrored_and_not_a_worker_passthrough_code() {
    use crate::office_worker::types::codes::OFFICE_WORKER_REQUEST_FAILED;
    use crate::office_worker::worker_codes::resolve_worker_error_code;
    assert_eq!(
        resolve_worker_error_code(Some(OFFICE_OP_REQUIRES_APPROVAL)),
        OFFICE_WORKER_REQUEST_FAILED
    );
    let mirror = include_str!("../../../../../src/platform/officeErrorCodes.ts");
    let doc = include_str!("../../../../../docs/error-codes.md");
    let quoted = format!("\"{OFFICE_OP_REQUIRES_APPROVAL}\"");
    assert!(mirror.contains(&quoted), "missing in officeErrorCodes.ts");
    assert!(
        doc.contains(&format!("`{OFFICE_OP_REQUIRES_APPROVAL}`")),
        "missing in docs/error-codes.md"
    );
}

#[test]
fn only_the_secure_route_applies_the_check() {
    let route = include_str!("office.rs");
    let docx_save = route
        .split("pub(crate) async fn docx_save(")
        .nth(1)
        .and_then(|rest| rest.split("pub(crate) async fn").next())
        .expect("docx_save handler present");
    assert!(docx_save.contains("check_agent_docx_change_set(&req.change_set)"));
    assert!(docx_save.find("check_agent_docx_change_set") < docx_save.find("save_docx("));
    // 带审批身份时在路径解析之后、写盘之前核销票据。
    let authorize = docx_save.find("authorize_approved_docx_ops(");
    assert!(authorize.is_some());
    assert!(docx_save.find("resolve_path_with_thread(") < authorize);
    assert!(authorize < docx_save.find("save_docx("));
    // 前端命令与共用的保存实现都不经过 Agent 准入。
    let command = include_str!("../../../commands/office.rs");
    let shared = include_str!("../../../office_worker/docx.rs");
    for (name, src) in [
        ("commands/office.rs", command),
        ("office_worker/docx.rs", shared),
    ] {
        assert!(!src.contains("check_agent_docx_change_set"), "{name}");
        assert!(!src.contains("AGENT_APPROVAL_REQUIRED_DOCX_OPS"), "{name}");
        assert!(!src.contains("authorize_approved_docx_ops"), "{name}");
    }
    assert!(command.contains("pub async fn office_save_docx("));
}

const APPROVAL_ID: &str = "thread-a:office:call-1";
const RESOLVED: &str = "C:/work/report.docx";

fn claim() -> DocxApprovalClaim {
    DocxApprovalClaim {
        approval_id: APPROVAL_ID.to_owned(),
        thread_id: "thread-a".to_owned(),
    }
}

/// 登记并（可选）作答一张与 `set` 绑定的票据。
fn store_for(set: &OfficeChangeSet, answer: Option<bool>) -> DocxTicketStore {
    let store = DocxTicketStore::default();
    let binding = DocxTicketBinding {
        thread_id: "thread-a".to_owned(),
        path: RESOLVED.to_owned(),
        change_set_sha256: change_set_digest(set),
    };
    store.register(APPROVAL_ID, binding, 10).unwrap();
    if let Some(approved) = answer {
        store.resolve(APPROVAL_ID, approved, 11).unwrap();
    }
    store
}

#[test]
fn approved_batch_passes_once_then_is_replayed() {
    let mut ops = allowed_ops();
    ops.extend(high_risk_ops());
    let set = change_set(ops);
    let store = store_for(&set, Some(true));
    let claim = claim();
    assert!(authorize_approved_docx_ops(&set, Some(&claim), RESOLVED, &store, 12).is_ok());
    let err = authorize_approved_docx_ops(&set, Some(&claim), RESOLVED, &store, 13)
        .expect_err("ticket is single use");
    assert_eq!(err.code, OFFICE_OP_REQUIRES_APPROVAL);
    assert!(err.message.contains("approval_replayed"), "{}", err.message);
}

#[test]
fn unapproved_denied_or_mismatched_claims_are_rejected() {
    let set = change_set(high_risk_ops());
    let claim = claim();
    for (answer, reason) in [(None, "approval_pending"), (Some(false), "approval_denied")] {
        let store = store_for(&set, answer);
        let err = authorize_approved_docx_ops(&set, Some(&claim), RESOLVED, &store, 12)
            .expect_err("not approved");
        assert_eq!(err.code, OFFICE_OP_REQUIRES_APPROVAL);
        assert!(err.message.contains(reason), "{}", err.message);
    }
    let store = store_for(&set, Some(true));
    let other = change_set(vec![
        json!({"kind": "docx_delete_comment", "comment_id": "9"}),
    ]);
    let err = authorize_approved_docx_ops(&other, Some(&claim), RESOLVED, &store, 12)
        .expect_err("different batch");
    assert!(err.message.contains("approval_change_set_mismatch"));
    let store = store_for(&set, Some(true));
    let err = authorize_approved_docx_ops(&set, Some(&claim), "C:/other.docx", &store, 12)
        .expect_err("different file");
    assert!(err.message.contains("approval_path_mismatch"));
}

#[test]
fn missing_claim_keeps_the_old_rejection_and_plain_batches_ignore_tickets() {
    let set = change_set(high_risk_ops());
    let store = DocxTicketStore::default();
    let err = authorize_approved_docx_ops(&set, None, RESOLVED, &store, 12).expect_err("no claim");
    assert_eq!(err.code, OFFICE_OP_REQUIRES_APPROVAL);
    let plain = change_set(allowed_ops());
    assert!(authorize_approved_docx_ops(&plain, None, RESOLVED, &store, 12).is_ok());
    assert!(authorize_approved_docx_ops(&plain, Some(&claim()), RESOLVED, &store, 12).is_ok());
}

#[test]
fn agent_save_request_accepts_optional_approval_and_drops_it_from_the_shared_request() {
    let body = json!({
        "path": "report.docx",
        "change_set": {"doc_kind": "docx", "ops": []},
        "thread_id": "t",
        "approval": {"approval_id": APPROVAL_ID, "thread_id": "thread-a"},
    });
    let parsed: AgentDocxSaveRequest = serde_json::from_value(body).unwrap();
    let (req, approval) = parsed.into_parts();
    assert_eq!(req.path, "report.docx");
    assert_eq!(req.thread_id.as_deref(), Some("t"));
    assert_eq!(approval.unwrap().approval_id, APPROVAL_ID);
    let bare: AgentDocxSaveRequest = serde_json::from_value(
        json!({"path": "a.docx", "change_set": {"doc_kind": "docx", "ops": []}}),
    )
    .unwrap();
    assert!(bare.into_parts().1.is_none());
}

fn replace_range_op() -> Value {
    json!({"kind": "docx_replace_range", "start": {"paragraph_id": "p0", "offset": 1},
        "end": {"paragraph_id": "p2", "offset": 0}, "paragraphs": ["x"]})
}

#[test]
fn editor_only_replace_range_is_rejected_at_the_agent_entry_even_when_approved() {
    let mut ops = allowed_ops();
    ops.push(replace_range_op());
    let set = change_set(ops);
    let err = check_agent_docx_editor_only(&set).expect_err("editor-only op must be rejected");
    assert_eq!(err.code, OFFICE_OP_UNSUPPORTED);
    assert!(
        err.message.contains("docx_replace_range"),
        "{}",
        err.message
    );
    assert!(err.to_string().starts_with("[OFFICE_OP_UNSUPPORTED] "));
    assert!(check_agent_docx_editor_only(&change_set(allowed_ops())).is_ok());
    assert_eq!(USER_EDITOR_ONLY_DOCX_OPS, &["docx_replace_range"]);
    // 不进审批名单：审批票据不能把它放行。
    assert!(agent_docx_ops_requiring_approval(&set).is_empty());
    let route = include_str!("office.rs");
    let docx_save = route
        .split("pub(crate) async fn docx_save(")
        .nth(1)
        .and_then(|rest| rest.split("pub(crate) async fn").next())
        .expect("docx_save handler present");
    let check = docx_save.find("check_agent_docx_editor_only(&req.change_set)");
    assert!(check.is_some());
    assert!(check < docx_save.find("authorize_approved_docx_ops("));
    assert!(check < docx_save.find("save_docx("));
    let command = include_str!("../../../commands/office.rs");
    assert!(!command.contains("check_agent_docx_editor_only"));
}

#[test]
fn agent_pptx_delete_comment_is_rejected_other_comment_ops_pass() {
    let pptx = |ops: Vec<Value>| -> OfficeChangeSet {
        serde_json::from_value(json!({"doc_kind": "pptx", "ops": ops})).expect("pptx set parses")
    };
    let add = json!({"kind": "pptx_add_comment", "slide_index": 0, "author": "A", "text": "t"});
    let reply = json!({"kind": "pptx_reply_comment", "slide_index": 0, "parent_id": "1-1",
        "author": "A", "text": "r"});
    let delete = json!({"kind": "pptx_delete_comment", "slide_index": 0, "comment_id": "1-1"});
    assert!(check_agent_pptx_change_set(&pptx(vec![add.clone(), reply])).is_ok());
    let err = check_agent_pptx_change_set(&pptx(vec![add, delete])).expect_err("delete blocked");
    assert_eq!(err.code, OFFICE_OP_REQUIRES_APPROVAL);
    assert!(
        err.message.contains("pptx_delete_comment"),
        "{}",
        err.message
    );
    let route = include_str!("office.rs");
    let pptx_save = route
        .split("pub(crate) async fn pptx_save(")
        .nth(1)
        .and_then(|rest| rest.split("pub(crate) async fn").next())
        .expect("pptx_save handler present");
    let check = pptx_save.find("check_agent_pptx_change_set(&req.change_set)");
    assert!(check.is_some());
    assert!(check < pptx_save.find("save_pptx("));
    assert!(!include_str!("../../../commands/office.rs").contains("check_agent_pptx_change_set"));
}
