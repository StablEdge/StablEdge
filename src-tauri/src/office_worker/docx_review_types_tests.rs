//! 批注修订只读模型的 serde 契约：worker JSON（camelCase）→ Rust → JSON 往返不丢字段；
//! 老数据（没有任何批注修订字段）照常解析，序列化后也不出现这些键。

use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::office_worker::types::DocxRunRevisionKind as RunKind;
use crate::office_worker::types::*;

const PAGE: &str = r#""page":{"widthTwips":11906,"heightTwips":16838,
  "margin":{"topTwips":1440,"rightTwips":1800,"bottomTwips":1440,"leftTwips":1800}},
  "images":[],"twipsPerInch":1440"#;

const RUN_STYLE: &str =
    r#"{"bold":false,"italic":false,"underline":false,"color":"","sizeHalfPt":null}"#;

/// 与 office-worker `docx.inspect` 实际输出同形（字段取自 worker 夹具输出，样式字段从简）。
fn worker_json() -> String {
    let rev = |kind: &str, id: u32| {
        format!(r#"{{"kind":"{kind}","id":"{id}","author":"Alice","date":"2026-04-01T00:00:00Z"}}"#)
    };
    let fc = |id: u32| {
        format!(
            r#"{{"id":"{id}","author":"Alice","date":null,"before":"b, sz(val=20)",
            "changes":[{{"property":"b","before":"on","after":null}},
            {{"property":"sz","before":"val=20","after":"val=24"}}]}}"#
        )
    };
    let pos = |run: &str, offset: u32| {
        format!(r#"{{"blockId":"p0","paragraphId":"p0","runId":"{run}","offset":{offset}}}"#)
    };
    let run = |id: &str, text: &str, extra: &str| {
        format!(r#"{{"id":"{id}","text":"{text}","style":{RUN_STYLE}{extra}}}"#)
    };
    let runs = [
        run("r0", "keep ", r#","commentIds":["0"]"#),
        run(
            "r1",
            "",
            &format!(
                r#","revision":{},"parentRevision":{},"deletedText":"gone","commentIds":["0"]"#,
                rev("del", 5),
                rev("ins", 4)
            ),
        ),
        run("r2", "fmt", &format!(r#","formatChange":{}"#, fc(6))),
        run(
            "r3",
            "",
            r#","revision":{"kind":"moveFrom","id":"8","author":"Alice","date":null,"moveName":"m1"},"deletedText":"moved""#,
        ),
    ]
    .join(",");
    let cell_paragraph = format!(
        r#"{{"kind":"paragraph","id":"tbl0-r0c0-p0","text":"cell","numberingText":null,
        "runs":[{}],"style":{{"align":"left"}}}}"#,
        run("r0", "cell", &format!(r#","revision":{}"#, rev("ins", 15)))
    );
    format!(
        r#"{{{PAGE},
        "comments":[{{"id":"0","author":"Alice","initials":"AL","date":"2026-04-01T00:00:00Z",
          "text":"note\nmore","paragraphs":["note","more"],"done":true,"parentId":"9",
          "paraId":"00000001","durableId":"1A2B3C4D",
          "anchor":{{"start":{},"end":{},"reference":{}}}}},
          {{"id":"1","author":"Dan","initials":"D","date":null,"text":"orphan",
          "paragraphs":["orphan"],"done":false,"anchor":null}}],
        "revisions":[
          {{"key":"rev0","kind":"paragraphFormat","id":"1","author":"Alice","date":null,
            "blockId":"p0","paragraphId":"p0","formatChange":{}}},
          {{"key":"rev1","kind":"del","id":"5","author":"Alice","date":null,"blockId":"p0",
            "paragraphId":"p0","runIds":["r1"],"text":"gone"}},
          {{"key":"rev2","kind":"markMoveFrom","id":"8","author":"Alice","date":null,
            "blockId":"p0","paragraphId":"p0","moveName":"m1"}},
          {{"key":"rev3","kind":"cellMerge","id":"13","author":"Alice","date":null,
            "blockId":"tbl0","rowId":"tbl0-r0","cellId":"tbl0-r0c0"}},
          {{"key":"rev4","kind":"sectionFormat","id":"16","author":"Alice","date":null,
            "blockId":null,"sectionIndex":0,"formatChange":{}}}],
        "people":[{{"author":"Alice","providerId":"AD","userId":"u1"}},{{"author":"Bob"}}],
        "blocks":[
          {{"kind":"paragraph","id":"p0","text":"keep fmt","runs":[{runs}],"numberingText":null,
            "style":{{"align":"left"}},"markRevision":{},"formatChange":{},"markFormatChange":{}}},
          {{"kind":"table","id":"tbl0","align":null,"formatChange":{},"rows":[
            {{"id":"tbl0-r0","heightTwips":null,"revision":{},"formatChange":{},"cells":[
              {{"id":"tbl0-r0c0","text":"cell","gridSpan":1,"style":{{"widthTwips":2000}},
                "paragraphs":[{cell_paragraph}],
                "revision":{{"kind":"cellMerge","id":"13","author":"Alice","date":null,
                  "vMerge":"cont","vMergeOrig":"rest"}},"formatChange":{}}}]}}]}}]}}"#,
        pos("r0", 0),
        pos("r2", 8),
        pos("r3", 8),
        fc(1),
        fc(16),
        rev("ins", 2),
        fc(1),
        fc(3),
        fc(10),
        rev("ins", 11),
        fc(12),
        fc(14),
    )
}

/// 新增的顶层 / 块 / run / 行 / 单元格字段：老数据序列化后一个都不能有。
const REVIEW_KEYS: &str = "comments revisions people markRevision formatChange markFormatChange \
    revision parentRevision deletedText commentIds paragraphs";
/// 批注 / 修订条目内部的字段。
const DETAIL_KEYS: &str =
    "parentId paraId durableId anchor reference runIds rowId cellId moveName \
    sectionIndex vMerge vMergeOrig providerId userId changes";

/// 递归收集 JSON 里出现的全部对象键。
fn keys(value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                out.insert(k.clone());
                keys(v, out);
            }
        }
        Value::Array(items) => items.iter().for_each(|v| keys(v, out)),
        _ => {}
    }
}

fn kind_of(revision: &Option<DocxRunRevision>) -> Option<RunKind> {
    revision.as_ref().map(|r| r.kind)
}

fn rev_id(revision: &Option<DocxRunRevision>) -> Option<&str> {
    revision.as_ref().map(|r| r.id.as_str())
}

fn fc_id(change: &Option<DocxFormatChange>) -> Option<&str> {
    change.as_ref().map(|f| f.id.as_str())
}

fn parse(json: &str) -> DocxInspectResult {
    serde_json::from_str(json).expect("worker JSON 应能解析为 DocxInspectResult")
}

#[test]
fn worker_review_fields_parse_and_round_trip() {
    let model = parse(&worker_json());

    let comments = model.comments.as_deref().expect("comments");
    let revisions = model.revisions.as_deref().expect("revisions");
    let people = model.people.as_deref().expect("people");
    assert_eq!(comments.len(), 2);
    let comment = &comments[0];
    assert!(comment.done);
    assert_eq!(comment.parent_id.as_deref(), Some("9"));
    assert_eq!(comment.durable_id.as_deref(), Some("1A2B3C4D"));
    let anchor = comment.anchor.as_ref().expect("锚点");
    assert_eq!(anchor.end.run_id.as_deref(), Some("r2"));
    assert_eq!(anchor.end.offset, 8);
    assert!(comments[1].anchor.is_none());

    let kinds: Vec<_> = revisions.iter().map(|r| r.kind).collect();
    assert_eq!(
        kinds,
        [
            DocxRevisionKind::ParagraphFormat,
            DocxRevisionKind::Del,
            DocxRevisionKind::MarkMoveFrom,
            DocxRevisionKind::CellMerge,
            DocxRevisionKind::SectionFormat,
        ]
    );
    assert_eq!(revisions[1].run_ids, Some(vec!["r1".into()]));
    assert_eq!(revisions[0].run_ids, None);
    assert_eq!(revisions[4].block_id, None);
    assert_eq!(revisions[4].section_index, Some(0));
    assert_eq!(people[0].provider_id.as_deref(), Some("AD"));
    assert_eq!(people[1].user_id, None);

    let DocxBlock::Paragraph {
        runs,
        mark_revision,
        format_change,
        mark_format_change,
        ..
    } = &model.blocks[0]
    else {
        panic!("blocks[0] 应为段落");
    };
    assert_eq!(kind_of(mark_revision), Some(RunKind::Ins));
    assert_eq!(format_change.as_ref().map(|f| f.changes.len()), Some(2));
    assert_eq!(mark_format_change.as_ref().map(|f| &*f.id), Some("3"));
    assert_eq!(runs[0].comment_ids, Some(vec!["0".into()]));
    assert_eq!(runs[2].comment_ids, None);
    assert_eq!(runs[1].text, "");
    assert_eq!(runs[1].deleted_text.as_deref(), Some("gone"));
    assert_eq!(kind_of(&runs[1].revision), Some(RunKind::Del));
    assert_eq!(rev_id(&runs[1].parent_revision), Some("4"));
    let change = &runs[2].format_change.as_ref().expect("rPrChange").changes[1];
    assert_eq!(change.before.as_deref(), Some("val=20"));
    assert_eq!(change.after.as_deref(), Some("val=24"));
    let moved = runs[3].revision.as_ref().expect("moveFrom");
    assert_eq!(moved.move_name.as_deref(), Some("m1"));

    let DocxBlock::Table {
        rows,
        format_change,
        ..
    } = &model.blocks[1]
    else {
        panic!("blocks[1] 应为表格");
    };
    assert_eq!(fc_id(format_change), Some("10"));
    assert_eq!(kind_of(&rows[0].revision), Some(RunKind::Ins));
    assert_eq!(fc_id(&rows[0].format_change), Some("12"));
    let cell = &rows[0].cells[0];
    let cell_revision = cell.revision.as_ref().expect("cellMerge");
    assert_eq!(cell_revision.kind, DocxCellRevisionKind::Merge);
    assert_eq!(cell_revision.v_merge_orig.as_deref(), Some("rest"));
    assert_eq!(fc_id(&cell.format_change), Some("14"));
    let paragraphs = cell.paragraphs.as_deref().expect("cell.paragraphs");
    let DocxBlock::Paragraph { id, runs, .. } = &paragraphs[0] else {
        panic!("cell.paragraphs[0] 应为段落");
    };
    assert_eq!(id, "tbl0-r0c0-p0");
    assert_eq!(rev_id(&runs[0].revision), Some("15"));

    // 宿主再序列化：camelCase 键齐全，且再解析一次结果不变。
    let first = serde_json::to_value(&model).unwrap();
    let mut seen = BTreeSet::new();
    keys(&first, &mut seen);
    let all_keys = format!("{REVIEW_KEYS} {DETAIL_KEYS}");
    for key in all_keys.split_whitespace() {
        assert!(seen.contains(key), "序列化结果缺少键 {key}");
    }
    let snake_case = seen.iter().any(|k| k.contains('_'));
    assert!(!snake_case, "不应出现 snake_case 键：{seen:?}");
    let second = serde_json::to_value(parse(&first.to_string())).unwrap();
    assert_eq!(first, second);
}

#[test]
fn legacy_json_without_review_fields_keeps_old_shape() {
    let json = format!(
        r#"{{{PAGE},"blocks":[
          {{"kind":"paragraph","id":"p0","text":"hi","numberingText":null,"style":{{"align":"left"}},
            "runs":[{{"id":"r0","text":"hi","style":{RUN_STYLE}}}]}},
          {{"kind":"table","id":"tbl0","rows":[{{"id":"tbl0-r0","cells":[
            {{"id":"tbl0-r0c0","text":"x","style":{{}}}}]}}]}}]}}"#
    );
    let model = parse(&json);
    assert!(model.comments.is_none() && model.revisions.is_none() && model.people.is_none());
    // 段落 / 表格上的 markRevision / formatChange 等由下面的键检查覆盖。
    let DocxBlock::Paragraph { runs, .. } = &model.blocks[0] else {
        panic!("blocks[0] 应为段落");
    };
    let run = &runs[0];
    assert!(run.revision.is_none() && run.parent_revision.is_none() && run.deleted_text.is_none());
    assert!(run.comment_ids.is_none() && run.format_change.is_none());
    let DocxBlock::Table { rows, .. } = &model.blocks[1] else {
        panic!("blocks[1] 应为表格");
    };
    assert!(rows[0].revision.is_none() && rows[0].format_change.is_none());
    let cell = &rows[0].cells[0];
    assert!(cell.paragraphs.is_none() && cell.revision.is_none() && cell.format_change.is_none());

    let mut seen = BTreeSet::new();
    keys(&serde_json::to_value(&model).unwrap(), &mut seen);
    for key in REVIEW_KEYS.split_whitespace() {
        assert!(!seen.contains(key), "老数据序列化后不应出现 {key}");
    }
}

#[test]
fn revision_kinds_serialize_as_camel_case() {
    let cases = [
        (json!(DocxRevisionKind::Ins), "ins"),
        (json!(DocxRevisionKind::MarkMoveFrom), "markMoveFrom"),
        (json!(DocxRevisionKind::RunFormat), "runFormat"),
        (json!(DocxRevisionKind::RowDel), "rowDel"),
        (json!(DocxRevisionKind::CellMerge), "cellMerge"),
        (json!(DocxRevisionKind::SectionFormat), "sectionFormat"),
        (json!(DocxRunRevisionKind::MoveTo), "moveTo"),
        (json!(DocxCellRevisionKind::Ins), "cellIns"),
    ];
    for (value, expected) in cases {
        assert_eq!(value, Value::String(expected.into()));
    }
    let kind: DocxRevisionKind = serde_json::from_str(r#""markFormat""#).unwrap();
    assert_eq!(kind, DocxRevisionKind::MarkFormat);
    assert!(serde_json::from_str::<DocxRunRevisionKind>(r#""cellIns""#).is_err());
}
