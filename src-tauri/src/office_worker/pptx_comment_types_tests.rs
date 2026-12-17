use super::super::types::{OfficeOp, PptxInspectResult};
use super::*;

#[test]
fn comment_ops_round_trip_with_kind_tag() {
    let raw =
        r#"{"kind":"pptx_add_comment","slide_index":1,"author":"A","text":"hi","shape_id":"3"}"#;
    let op: OfficeOp = serde_json::from_str(raw).expect("parse add");
    let OfficeOp::PptxAddComment(add) = &op else {
        panic!("expected PptxAddComment, got {op:?}");
    };
    assert_eq!(add.shape_id.as_deref(), Some("3"));
    assert_eq!(add.x_emu, None);
    let back = serde_json::to_value(&op).expect("serialize");
    assert_eq!(back["kind"], "pptx_add_comment");
    assert!(back.get("x_emu").is_none());
}

#[test]
fn set_done_and_delete_parse() {
    let done: OfficeOp = serde_json::from_str(
        r#"{"kind":"pptx_set_comment_done","slide_index":0,"comment_id":"{G}","done":true}"#,
    )
    .expect("parse done");
    assert!(matches!(
        done,
        OfficeOp::PptxSetCommentDone(PptxSetCommentDoneOp { done: true, .. })
    ));
    let del: OfficeOp = serde_json::from_str(
        r#"{"kind":"pptx_delete_comment","slide_index":0,"comment_id":"1-1"}"#,
    )
    .expect("parse delete");
    assert!(matches!(del, OfficeOp::PptxDeleteComment(_)));
}

#[test]
fn inspect_comments_are_optional() {
    let old = r#"{"slide_count":1,"slides":[{"index":0,"part_name":"p","texts":[]}]}"#;
    let parsed: PptxInspectResult = serde_json::from_str(old).expect("parse old inspect");
    assert!(parsed.comment_format.is_none());
    assert!(parsed.slides[0].comments.is_none());
    let new = r#"{"slide_count":1,"comment_format":"legacy","slides":[{"index":0,"part_name":"p","texts":[],
        "comments":[{"comment_id":"1-1","parent_id":null,"format":"legacy","author":"A","initials":"A",
        "date":null,"text":"t","resolved":false,"x_emu":0,"y_emu":0,"anchor_shape_id":null}]}]}"#;
    let parsed: PptxInspectResult = serde_json::from_str(new).expect("parse inspect with comments");
    assert_eq!(parsed.comment_format.as_deref(), Some("legacy"));
    assert_eq!(parsed.slides[0].comments.as_ref().map(Vec::len), Some(1));
}
