//! recall `conversation get`（按 id 读取与分页读取）给进度段输出 `assistant_progress`：
//! 有审批卡、没有审批卡、旧数据（没有迭代 id）三种，以及旧格式存储与检索命中不受影响。

use crate::recall::conversation::{
    get, get_page, reindex_thread, search, PageRequest, VisibleConversationSegment,
};
use crate::recall::generated_contract::VisibleConversationRole;
use crate::storage::db::{open_user_db, thread_content};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

const THREAD: &str = "t";

fn db() -> (TempDir, Connection) {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("user db");
    conn.execute(
        "INSERT INTO thread (
            id, title, meta_json, updated_at, created_at, is_pinned,
            msg_count, token_count, summary, workspace_uuid, is_hidden
         ) VALUES (?1, ?1, '{}', '100', 100, 0, 1, 0, NULL, 'ws', 0)",
        params![THREAD],
    )
    .expect("thread fixture");
    (dir, conn)
}

#[derive(Clone, Copy)]
enum Variant {
    NoApproval,
    WithApproval,
    LegacyNoIteration,
}

const VARIANTS: [Variant; 3] = [
    Variant::NoApproval,
    Variant::WithApproval,
    Variant::LegacyNoIteration,
];

/// 上一轮的单段回答 + 本轮「进度话 → 工具调用 → 结论」；按 seqNo 排序。
fn segments(variant: Variant) -> Vec<Value> {
    let iteration = |segment: Value, id: &str| match (variant, segment) {
        (Variant::LegacyNoIteration, segment) => segment,
        (_, mut segment) => {
            segment["modelIterationId"] = json!(id);
            segment
        }
    };
    let mut all = vec![
        json!({"id": "u0", "seqNo": 1, "turnId": "u-0", "segType": "user", "content": "上一轮"}),
        iteration(
            json!({"id": "a0", "seqNo": 2, "turnId": "a-0", "segType": "assistant_final", "content": "上一轮的回答"}),
            "it0",
        ),
        json!({"id": "u1", "seqNo": 3, "turnId": "u-1", "segType": "user", "content": "切成英文"}),
        iteration(
            json!({"id": "a1", "seqNo": 4, "turnId": "a-1", "segType": "assistant_final", "content": "Now toggle to English."}),
            "it1",
        ),
    ];
    if matches!(variant, Variant::WithApproval) {
        all.push(
            json!({"id": "p1", "seqNo": 5, "turnId": "a-1", "segType": "tool_permission",
            "content": "", "metadata": {"approvalId": "ap-1", "status": "approved"}}),
        );
    }
    all.push(iteration(
        json!({"id": "c1", "seqNo": 6, "turnId": "a-1", "segType": "tool_call", "content": "{}"}),
        "it1",
    ));
    all.push(iteration(
        json!({"id": "r1", "seqNo": 7, "turnId": "a-1", "segType": "tool_result", "content": "ok"}),
        "it1",
    ));
    all.push(iteration(
        json!({"id": "a2", "seqNo": 8, "turnId": "a-1", "segType": "assistant_final", "content": "完成"}),
        "it2",
    ));
    all
}

const EXPECTED_ROLES: [(&str, &str); 5] = [
    ("u0", "user"),
    ("a0", "assistant_final"),
    ("u1", "user"),
    ("a1", "assistant_progress"),
    ("a2", "assistant_final"),
];

fn roles<'a>(
    segments: impl Iterator<Item = &'a VisibleConversationSegment>,
) -> Vec<(String, String)> {
    segments
        .map(|segment| (segment.segment_id.clone(), segment.role.clone()))
        .collect()
}

fn progress_a1() -> Vec<(String, String)> {
    vec![("a1".to_string(), "assistant_progress".to_string())]
}

fn expected() -> Vec<(String, String)> {
    EXPECTED_ROLES
        .iter()
        .map(|(id, role)| (id.to_string(), role.to_string()))
        .collect()
}

#[test]
fn get_by_ids_marks_progress_segments() {
    for variant in VARIANTS {
        let (_dir, conn) = db();
        thread_content::write_segments(&conn, THREAD, &segments(variant)).expect("segments");
        let all = get(&conn, None, THREAD, None).expect("get");
        assert_eq!(roles(all.iter()), expected());
        let ids = vec!["a1".to_string()];
        let selected = get(&conn, None, THREAD, Some(ids.as_slice())).expect("get ids");
        assert_eq!(roles(selected.iter()), progress_a1());
    }
}

#[test]
fn page_marks_progress_segments() {
    for variant in VARIANTS {
        let (_dir, conn) = db();
        thread_content::write_segments(&conn, THREAD, &segments(variant)).expect("segments");
        let page = get_page(&conn, None, THREAD, PageRequest::default()).expect("page");
        assert_eq!(roles(page.segments.iter()), expected());
    }
}

#[test]
fn page_looks_past_its_own_end_for_the_tool_call() {
    let (_dir, conn) = db();
    thread_content::write_segments(&conn, THREAD, &segments(Variant::NoApproval))
        .expect("segments");
    let first = get_page(&conn, None, THREAD, PageRequest::default()).expect("page");
    let u1 = first
        .segments
        .iter()
        .find(|s| s.segment_id == "u1")
        .and_then(|s| s.index);
    let request = PageRequest {
        limit: Some(1),
        before: None,
        after: u1,
    };
    let page = get_page(&conn, None, THREAD, request).expect("page");
    assert_eq!(roles(page.segments.iter()), progress_a1());
}

#[test]
fn legacy_storage_page_marks_progress_segments() {
    for variant in VARIANTS {
        let (_dir, conn) = db();
        let content = Value::Array(segments(variant)).to_string();
        conn.execute(
            "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES (?1, ?1, ?2, '100')",
            params![THREAD, content],
        )
        .expect("legacy segment");
        let page = get_page(&conn, None, THREAD, PageRequest::default()).expect("page");
        assert_eq!(roles(page.segments.iter()), expected());
    }
}

#[test]
fn search_hits_keep_assistant_final_role() {
    let (_dir, conn) = db();
    let all = segments(Variant::WithApproval);
    thread_content::write_segments(&conn, THREAD, &all).expect("segments");
    reindex_thread(&conn, THREAD, Some("ws"), &Value::Array(all).to_string()).expect("index");
    let hits = search(&conn, None, "toggle", 20, None, None).expect("search");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].segment_id, "a1");
    assert_eq!(hits[0].role, VisibleConversationRole::AssistantFinal);
}
