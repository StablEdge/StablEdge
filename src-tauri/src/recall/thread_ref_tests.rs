use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::*;
use crate::recall::generated_contract::{
    ConversationSearchHit, VisibleConversationRole, SCHEMA_VERSION,
};
use crate::recall::same_title::{same_title_groups, SAME_TITLE_THREADS_MAX};
use crate::storage::db::open_user_db;

pub(crate) const UNIQUE: &str = "thread-0a1b2c3d4e5f60718293a4b5c6d7e8f9";
pub(crate) const TWIN_A: &str = "thread-77aa88bb11112222333344445555aaaa";
pub(crate) const TWIN_B: &str = "thread-77aa88bb99998888777766665555bbbb";
pub(crate) const HIDDEN: &str = "thread-deadbeef00000000000000000000aaaa";
pub(crate) const SUBAGENT: &str = "subagent-deadbeef1111";

/// `(id, title, workspace, hidden, updated_at)`。
pub(crate) const THREADS: &[(&str, &str, Option<&str>, i64, i64)] = &[
    (UNIQUE, "唯一对话", Some("ws-1"), 0, 300),
    (TWIN_A, "同名对话", Some("ws-1"), 0, 100),
    (TWIN_B, "同名对话", None, 0, 200),
    (HIDDEN, "隐藏任务", Some("ws-1"), 1, 400),
    (SUBAGENT, "子代理", Some("ws-1"), 1, 500),
];

pub(crate) fn seed_threads(conn: &Connection) {
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
         VALUES ('ws-1', 'D:/ws-1', '主项目', '1', '1')",
        [],
    )
    .unwrap();
    for (id, title, workspace, hidden, updated) in THREADS {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?2, '{}', ?3, ?4, ?5)",
            params![id, title, updated.to_string(), hidden, workspace],
        )
        .unwrap();
    }
}

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_threads(&conn);
    (dir, conn)
}

#[test]
fn full_id_passes_through_unchanged_even_when_hidden() {
    let (_dir, conn) = setup();
    for id in [UNIQUE, HIDDEN, SUBAGENT] {
        let resolved = resolve(&conn, &format!(" {id} ")).unwrap();
        assert_eq!(resolved.thread_id, id);
        assert!(
            resolved.matched.is_none(),
            "完整 id 不走前缀解析，可见性由调用方照旧校验"
        );
    }
}

#[test]
fn unique_prefix_resolves_with_title_and_project() {
    let (_dir, conn) = setup();
    for short in [&UNIQUE[..15], &UNIQUE[7..15]] {
        let resolved = resolve(&conn, short).unwrap();
        assert_eq!(resolved.thread_id, UNIQUE);
        let matched = resolved.matched.unwrap();
        assert_eq!(matched.title, "唯一对话");
        assert_eq!(matched.workspace_uuid.as_deref(), Some("ws-1"));
        assert_eq!(matched.workspace_name.as_deref(), Some("主项目"));
        assert_eq!(matched.updated_at, 300);
    }
}

#[test]
fn ambiguous_prefix_lists_candidates_newest_first() {
    let (_dir, conn) = setup();
    match resolve(&conn, "77aa88bb").unwrap_err() {
        ThreadRefError::Ambiguous { total, candidates } => {
            assert_eq!(total, 2);
            let ids: Vec<_> = candidates.iter().map(|c| c.thread_id.as_str()).collect();
            assert_eq!(ids, [TWIN_B, TWIN_A]);
            assert_eq!(candidates[0].workspace_uuid, None, "全局对话没有项目");
            assert_eq!(candidates[1].workspace_name.as_deref(), Some("主项目"));
        }
        other => panic!("expected ambiguous, got {other:?}"),
    }
}

#[test]
fn ambiguous_candidates_are_capped() {
    let (_dir, conn) = setup();
    for index in 0..THREAD_CANDIDATES_MAX + 2 {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, 't', '{}', '1')",
            [format!("thread-cafebabe{index:04}")],
        )
        .unwrap();
    }
    match resolve(&conn, "thread-cafebabe").unwrap_err() {
        ThreadRefError::Ambiguous { total, candidates } => {
            assert_eq!(total, THREAD_CANDIDATES_MAX + 2);
            assert_eq!(candidates.len(), THREAD_CANDIDATES_MAX);
        }
        other => panic!("expected ambiguous, got {other:?}"),
    }
}

#[test]
fn hidden_and_subagent_threads_never_match_nor_appear_as_candidates() {
    let (_dir, conn) = setup();
    for short in ["deadbeef", "thread-deadbeef0000", "subagent-deadbeef"] {
        match resolve(&conn, short).unwrap_err() {
            ThreadRefError::NotFound(nearest) => {
                assert!(
                    nearest
                        .iter()
                        .all(|c| c.thread_id != HIDDEN && c.thread_id != SUBAGENT),
                    "隐藏线程不进候选"
                );
            }
            other => panic!("expected not found for {short}, got {other:?}"),
        }
    }
}

#[test]
fn threads_of_another_account_are_not_matched() {
    let (_dir, conn) = setup();
    // 另一个账号的 user.db：里面的对话在当前账号的库里根本不存在。
    let other_dir = tempdir().unwrap();
    let other = open_user_db(other_dir.path()).unwrap();
    other
        .execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) \
             VALUES ('thread-f00dface12345678', '别的账号', '{}', '1')",
            [],
        )
        .unwrap();
    assert!(resolve(&other, "f00dface").is_ok());
    let error = resolve(&conn, "f00dface").unwrap_err();
    assert!(matches!(&error, ThreadRefError::NotFound(nearest) if nearest.is_empty()));
    assert!(error
        .message("f00dface")
        .contains("complete thread id is required"));
}

#[test]
fn not_found_offers_nearest_visible_candidates() {
    let (_dir, conn) = setup();
    let error = resolve(&conn, "77aa88bc").unwrap_err();
    let message = error.message("77aa88bc");
    assert!(message.contains("complete thread id is required"));
    let ids: Vec<_> = error
        .into_candidates()
        .into_iter()
        .map(|c| c.thread_id)
        .collect();
    assert_eq!(ids, [TWIN_B, TWIN_A]);
}

#[test]
fn too_short_prefix_is_rejected_without_matching() {
    let (_dir, conn) = setup();
    let short = &UNIQUE[..7 + SHORT_ID_MIN_CHARS - 1];
    let error = resolve(&conn, short).unwrap_err();
    assert!(matches!(error, ThreadRefError::TooShort));
    assert!(error
        .message(short)
        .contains("complete thread id is required"));
    assert!(error.into_candidates().is_empty());
    assert!(matches!(
        resolve(&conn, "0a1b").unwrap_err(),
        ThreadRefError::TooShort
    ));
}

fn hit(thread_id: &str, title: &str) -> ConversationSearchHit {
    ConversationSearchHit {
        schema_version: SCHEMA_VERSION,
        thread_id: thread_id.to_owned(),
        title: title.to_owned(),
        updated_at: 0,
        workspace_uuid: String::new(),
        segment_id: "s".to_owned(),
        role: VisibleConversationRole::User,
        snippet: String::new(),
    }
}

#[test]
fn same_title_groups_list_every_visible_namesake() {
    let (_dir, conn) = setup();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden) \
         VALUES ('subagent-x', '同名对话', '{}', '999', 1)",
        [],
    )
    .unwrap();
    let groups =
        same_title_groups(&conn, &[hit(TWIN_A, "同名对话"), hit(UNIQUE, "唯一对话")]).unwrap();
    assert_eq!(groups.len(), 1, "不重名的标题不标");
    let group = &groups[0];
    assert_eq!(
        (group.title.as_str(), group.total),
        ("同名对话", 2),
        "隐藏线程不计"
    );
    let ids: Vec<_> = group.threads.iter().map(|c| c.thread_id.as_str()).collect();
    assert_eq!(
        ids,
        [TWIN_A, TWIN_B],
        "命中的排前面，未命中的同名对话也列出"
    );
    assert_eq!(group.threads[0].workspace_name.as_deref(), Some("主项目"));
    assert_eq!(group.threads[1].updated_at, 200);
    assert!(group.threads.len() <= SAME_TITLE_THREADS_MAX);
}
