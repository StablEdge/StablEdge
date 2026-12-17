//! 批注 / 修订写入 op 的 serde 契约：前端 JSON（snake_case + `kind` 标签）→ `OfficeOp` → 发给 worker 的
//! JSON 往返不丢字段；老的 `docx_replace_paragraph_text` 不出现 `tracked` 键；作者常量与错误码与 worker 一致；
//! 落盘命令 `office_save_docx` 仍在命令登记册里（新 op 不新增命令）。

use serde_json::{json, Value};

use crate::office_worker::types::*;
use crate::office_worker::worker_codes::{
    resolve_worker_error_code, OFFICE_DOC_PROTECTED, OFFICE_REVISION_MISMATCH,
    OFFICE_WRITE_VALIDATION_FAILED,
};

fn round_trip(input: Value) -> (OfficeOp, Value) {
    let op: OfficeOp = serde_json::from_value(input).expect("op parses");
    let back = serde_json::to_value(&op).expect("op serializes");
    (op, back)
}

#[test]
fn every_new_op_round_trips_unchanged() {
    let ops = [
        json!({"kind": "docx_replace_paragraph_text", "paragraph_id": "p0", "text": "x",
            "tracked": {"author": DOCX_AGENT_REVISION_AUTHOR, "date": "2026-05-01T00:00:00Z"}}),
        json!({"kind": "docx_replace_paragraph_text", "paragraph_id": "p0", "text": "x",
            "tracked": {"author": "Ann"}}),
        json!({"kind": "docx_accept_revision", "key": "rev3", "revision_kind": "markDel",
            "author": "Bob", "date": null, "id": "7", "block_id": "p2", "paragraph_id": "p2"}),
        json!({"kind": "docx_reject_revision", "key": "rev0", "revision_kind": "moveFrom",
            "author": "Bob", "date": "2026-02-01T10:00:00Z", "cell_id": "tbl0-r0c1",
            "run_ids": ["r1", "r2"], "move_name": "move1"}),
        json!({"kind": "docx_reject_revision", "key": "rev9", "revision_kind": "sectionFormat",
            "author": "A", "date": null, "section_index": 1}),
        json!({"kind": "docx_accept_all_revisions"}),
        json!({"kind": "docx_reject_all_revisions", "authors": ["Bob", "Ann"]}),
        json!({"kind": "docx_add_comment", "paragraph_id": "tbl0-r0c0-p1", "start": 2, "end": 5,
            "text": "a <&]]>\"\nb", "author": "Ann", "initials": "A", "date": "2026-05-01T00:00:00Z"}),
        json!({"kind": "docx_add_comment", "paragraph_id": "p0", "text": "whole", "author": "Ann"}),
        json!({"kind": "docx_reply_comment", "parent_id": "3", "text": "re", "author": "Bob"}),
        json!({"kind": "docx_update_comment", "comment_id": "3", "text": "new"}),
        json!({"kind": "docx_set_comment_done", "comment_id": "3", "done": true}),
        json!({"kind": "docx_delete_comment", "comment_id": "3"}),
        json!({"kind": "docx_replace_range", "start": {"paragraph_id": "p1", "offset": 3},
            "end": {"paragraph_id": "p4", "offset": 0}, "paragraphs": ["a", "", "b"],
            "tracked": {"author": "Ann", "date": "2026-05-01T00:00:00Z"}}),
        json!({"kind": "docx_replace_range", "start": {"paragraph_id": "p0", "offset": 0},
            "end": {"paragraph_id": "p0", "offset": 2}, "paragraphs": []}),
    ];
    for input in ops {
        let (_, back) = round_trip(input.clone());
        assert_eq!(back, input);
    }
}

#[test]
fn legacy_replace_has_no_tracked_key() {
    let input = json!({"kind": "docx_replace_paragraph_text", "paragraph_id": "p0", "text": "x"});
    let (op, back) = round_trip(input.clone());
    assert!(matches!(
        op,
        OfficeOp::DocxReplaceParagraphText { tracked: None, .. }
    ));
    assert_eq!(back, input);
}

#[test]
fn revision_target_date_is_always_sent_and_kind_is_checked() {
    let input = json!({"kind": "docx_accept_revision", "key": "rev0", "revision_kind": "ins",
        "author": "A", "paragraph_id": "p0"});
    let (op, back) = round_trip(input);
    match op {
        OfficeOp::DocxAcceptRevision(target) => {
            assert_eq!(target.revision_kind, DocxRevisionKind::Ins);
            assert_eq!(target.date, None);
        }
        other => panic!("unexpected op {other:?}"),
    }
    assert_eq!(back["date"], Value::Null);
    let bad = json!({"kind": "docx_accept_revision", "key": "rev0", "revision_kind": "nope",
        "author": "A", "paragraph_id": "p0"});
    assert!(serde_json::from_value::<OfficeOp>(bad).is_err());
    let missing = json!({"kind": "docx_set_comment_done", "comment_id": "1"});
    assert!(serde_json::from_value::<OfficeOp>(missing).is_err());
}

#[test]
fn replace_range_requires_both_points_and_paragraphs() {
    let input = json!({"kind": "docx_replace_range", "start": {"paragraph_id": "p0", "offset": 1},
        "end": {"paragraph_id": "p2", "offset": 0}, "paragraphs": ["x"]});
    let (op, back) = round_trip(input.clone());
    match op {
        OfficeOp::DocxReplaceRange(range) => {
            assert_eq!(range.start.offset, 1);
            assert_eq!(range.end.paragraph_id, "p2");
            assert_eq!(range.tracked, None);
        }
        other => panic!("unexpected op {other:?}"),
    }
    assert_eq!(back, input);
    for missing in ["start", "end", "paragraphs"] {
        let mut bad = input.clone();
        bad.as_object_mut().unwrap().remove(missing);
        assert!(
            serde_json::from_value::<OfficeOp>(bad).is_err(),
            "{missing}"
        );
    }
    let negative = json!({"kind": "docx_replace_range", "start": {"paragraph_id": "p0", "offset": -1},
        "end": {"paragraph_id": "p0", "offset": 0}, "paragraphs": []});
    assert!(serde_json::from_value::<OfficeOp>(negative).is_err());
}

#[test]
fn agent_author_matches_worker_constant() {
    let worker = include_str!("../../../office-worker/docx-constants.mjs");
    assert_eq!(DOCX_AGENT_REVISION_AUTHOR, "StablEdge Agent");
    assert!(worker.contains(&format!(
        "AGENT_REVISION_AUTHOR = \"{DOCX_AGENT_REVISION_AUTHOR}\""
    )));
}

#[test]
fn new_worker_codes_are_registered_and_mirrored() {
    let worker = include_str!("../../../office-worker/worker-errors.mjs");
    for code in [
        OFFICE_REVISION_MISMATCH,
        OFFICE_WRITE_VALIDATION_FAILED,
        OFFICE_DOC_PROTECTED,
    ] {
        assert_eq!(resolve_worker_error_code(Some(code)), code);
        assert!(
            worker.contains(&format!("\"{code}\"")),
            "{code} missing in worker"
        );
    }
}

#[test]
fn save_command_stays_active_in_command_policy() {
    let policy: Value = serde_json::from_str(include_str!("../../command-policy.json"))
        .expect("command-policy.json parses");
    let commands = policy["commands"].as_array().expect("commands array");
    let save = commands
        .iter()
        .find(|c| c["name"] == "office_save_docx")
        .expect("office_save_docx registered");
    assert_eq!(save["status"], "active");
    assert_eq!(save["domain"], "office");
}
