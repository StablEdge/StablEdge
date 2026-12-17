use super::*;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_content::{self, PatchRefusal};
use tempfile::tempdir;

fn thread(id: &str, title: &str) -> ThreadInfo {
    ThreadInfo {
        id: id.into(),
        title: title.into(),
        created_at: 1,
        updated_at: 2,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid: None,
        cache_epoch: default_cache_epoch(),
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: None,
        archived_at: None,
    }
}

#[test]
fn deleting_a_thread_removes_its_context_cycle() {
    use crate::storage::db::context_cycle::{self, ContextCycle};
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    upsert_thread(&conn, &thread("t1", "a")).unwrap();
    let cycle = ContextCycle {
        cycle_id: "c1".into(),
        anchor: String::new(),
        snapshot: "s".into(),
        baseline_json: "{}".into(),
        started_at_ms: 1,
    };
    context_cycle::commit(&conn, "t1", "", &cycle).unwrap();
    delete_thread(&conn, "t1").unwrap();

    assert_eq!(context_cycle::get(&conn, "t1").unwrap(), None);
}

#[test]
fn deleting_a_thread_removes_its_thread_memory_only() {
    use crate::recall::thread_memory;
    let root = tempdir().unwrap();
    let mut conn = open_user_db(root.path()).unwrap();
    upsert_thread(&conn, &thread("t1", "a")).unwrap();
    upsert_thread(&conn, &thread("t2", "b")).unwrap();
    thread_memory::append(&mut conn, "t1", "随对话删除").unwrap();
    thread_memory::append(&mut conn, "t2", "别的对话").unwrap();

    delete_thread(&conn, "t1").unwrap();

    assert!(thread_memory::list(&conn, "t1").unwrap().is_empty());
    assert_eq!(thread_memory::list(&conn, "t2").unwrap().len(), 1);
}

#[test]
fn legacy_import_adds_missing_threads_without_overwriting_existing_db_rows() {
    let dir = tempdir().unwrap();
    let user_root = dir.path().join("user");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(conv.join("old").as_path()).unwrap();
    std::fs::create_dir_all(conv.join("keep").as_path()).unwrap();
    let legacy = vec![thread("old", "Old From Json"), thread("keep", "Stale Json")];
    std::fs::write(
        conv.join("index.json"),
        serde_json::to_string(&legacy).unwrap(),
    )
    .unwrap();
    std::fs::write(conv.join("old").join("segments.json"), r#"[{"id":"m1"}]"#).unwrap();
    std::fs::write(
        conv.join("keep").join("segments.json"),
        r#"[{"id":"stale"}]"#,
    )
    .unwrap();

    let conn = open_user_db(&user_root).unwrap();
    upsert_thread(&conn, &thread("keep", "Fresh DB")).unwrap();
    save_messages(&conn, "keep", r#"[{"id":"fresh"}]"#, 1).unwrap();

    ensure_legacy_imported(&conn, &conv).unwrap();

    assert_eq!(
        get_thread(&conn, "old").unwrap().unwrap().title,
        "Old From Json"
    );
    assert_eq!(load_messages(&conn, "old").unwrap(), r#"[{"id":"m1"}]"#);
    assert_eq!(
        get_thread(&conn, "keep").unwrap().unwrap().title,
        "Fresh DB"
    );
    assert_eq!(load_messages(&conn, "keep").unwrap(), r#"[{"id":"fresh"}]"#);

    // Marker makes the second call a no-op.
    std::fs::write(
        conv.join("index.json"),
        serde_json::to_string(&vec![thread("newer", "No")]).unwrap(),
    )
    .unwrap();
    ensure_legacy_imported(&conn, &conv).unwrap();
    assert!(get_thread(&conn, "newer").unwrap().is_none());
}

/// 隐藏线程（子代理）不得出现在 list_threads，但按 id 仍可直查。
#[test]
fn hidden_threads_are_excluded_from_list_but_loadable_by_id() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("visible", "普通会话")).unwrap();
    upsert_thread(&conn, &thread("subagent-w1", "子代理调研")).unwrap();
    set_thread_hidden(&conn, "subagent-w1", true).unwrap();
    save_messages(&conn, "subagent-w1", r#"[{"id":"s1"}]"#, 1).unwrap();

    let listed = list_threads(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "visible");

    // 直查与消息加载不受隐藏位影响（sub_agent 标签页路径）。
    assert!(get_thread(&conn, "subagent-w1").unwrap().is_some());
    assert_eq!(
        load_messages(&conn, "subagent-w1").unwrap(),
        r#"[{"id":"s1"}]"#
    );
}

/// save_messages 自动建线程的旁路不改变隐藏位（默认可见 0）。
#[test]
fn update_thread_preserves_hidden_flag() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("subagent-w2", "子代理")).unwrap();
    set_thread_hidden(&conn, "subagent-w2", true).unwrap();
    // update_thread 走 get + upsert,upsert 列清单不含 is_hidden → 必须保留。
    update_thread(
        &conn,
        "subagent-w2",
        ThreadUpdatePatch {
            title: Some("改名".into()),
            ..ThreadUpdatePatch::default()
        },
    )
    .unwrap();
    assert!(list_threads(&conn).unwrap().is_empty());
}

#[test]
fn upsert_thread_preserves_creation_workspace_binding() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let mut original = thread("bound", "Original");
    original.workspace_uuid = Some("workspace-a".into());
    upsert_thread(&conn, &original).unwrap();

    let mut update = original;
    update.title = "Updated".into();
    update.workspace_uuid = Some("workspace-b".into());
    upsert_thread(&conn, &update).unwrap();

    let stored = get_thread(&conn, "bound").unwrap().unwrap();
    assert_eq!(stored.title, "Updated");
    assert_eq!(stored.workspace_uuid.as_deref(), Some("workspace-a"));
}

#[test]
fn cache_epoch_defaults_to_one_and_preserves_other_meta() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("cache", "缓存会话")).unwrap();
    conn.execute(
        r#"UPDATE thread SET meta_json = '{"other":"keep"}' WHERE id = 'cache'"#,
        [],
    )
    .unwrap();

    assert_eq!(get_thread(&conn, "cache").unwrap().unwrap().cache_epoch, 1);
    update_thread(
        &conn,
        "cache",
        ThreadUpdatePatch {
            cache_epoch: Some(3),
            history_trim_fingerprint: Some("trim-v2".into()),
            structure_fingerprint: Some("structure-v2".into()),
            scope_fingerprint: Some("scope-v2".into()),
            model_config_fingerprint: Some("models-v2".into()),
            cache_boundary_pending: Some(r#"{"reason":"withdraw","baseCacheEpoch":3}"#.into()),
            ..ThreadUpdatePatch::default()
        },
    )
    .unwrap();

    let updated = get_thread(&conn, "cache").unwrap().unwrap();
    assert_eq!(updated.cache_epoch, 3);
    assert_eq!(updated.history_trim_fingerprint, "trim-v2");
    assert_eq!(updated.structure_fingerprint, "structure-v2");
    assert_eq!(updated.scope_fingerprint, "scope-v2");
    assert_eq!(updated.model_config_fingerprint, "models-v2");
    assert!(updated.cache_boundary_pending.is_some());
    let meta = thread_meta(&conn, "cache").unwrap();
    assert_eq!(
        meta.get("other").and_then(|value| value.as_str()),
        Some("keep")
    );
    assert_eq!(
        meta.get(CACHE_EPOCH_META_KEY)
            .and_then(|value| value.as_u64()),
        Some(3)
    );
    assert_eq!(
        meta.get(HISTORY_TRIM_FINGERPRINT_META_KEY)
            .and_then(|value| value.as_str()),
        Some("trim-v2")
    );
    assert_eq!(
        meta.get(STRUCTURE_FINGERPRINT_META_KEY)
            .and_then(|value| value.as_str()),
        Some("structure-v2")
    );
    assert_eq!(
        meta.get(SCOPE_FINGERPRINT_META_KEY)
            .and_then(|value| value.as_str()),
        Some("scope-v2")
    );
}

#[test]
fn fork_origin_without_cache_epoch_reads_as_epoch_one() {
    let origin = forked_from_meta_json(
        r#"{"forked_from":{"thread_id":"parent","anchor_turn_id":"turn-1","forked_at":42}}"#,
    )
    .unwrap();
    assert_eq!(origin.cache_epoch, 1);
}

#[test]
fn fork_origin_survives_later_updates_without_it() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let origin = ThreadForkOrigin {
        thread_id: "parent".into(),
        anchor_turn_id: "turn-1".into(),
        forked_at: 42,
        cache_epoch: 3,
        subagent_thread_id: None,
    };
    let mut forked = thread("child", "Fork");
    forked.forked_from = Some(origin.clone());
    upsert_thread(&conn, &forked).unwrap();

    update_thread(
        &conn,
        "child",
        ThreadUpdatePatch {
            title: Some("Renamed".into()),
            ..Default::default()
        },
    )
    .unwrap();
    upsert_thread(&conn, &thread("child", "Overwritten")).unwrap();

    assert_eq!(
        get_thread(&conn, "child").unwrap().unwrap().forked_from,
        Some(origin)
    );
    assert!(get_thread(&conn, "child")
        .unwrap()
        .is_some_and(|t| t.title == "Overwritten"));
    upsert_thread(&conn, &thread("plain", "Plain")).unwrap();
    assert_eq!(
        get_thread(&conn, "plain").unwrap().unwrap().forked_from,
        None
    );
}

fn indexed(conn: &Connection, thread_id: &str) -> Vec<(String, String, String)> {
    let mut statement = conn
        .prepare(
            "SELECT segment_id, role, content FROM conversation_visible_fts
             WHERE thread_id = ?1 ORDER BY segment_id",
        )
        .unwrap();
    statement
        .query_map([thread_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn seg(id: &str, seq: i64, seg_type: &str, content: &str) -> serde_json::Value {
    serde_json::json!({
        "id": id, "seqNo": seq, "createdAt": seq, "segType": seg_type, "content": content
    })
}

#[test]
fn patch_keeps_content_and_search_index_identical_to_a_full_save() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("p", "Patched")).unwrap();
    upsert_thread(&conn, &thread("f", "Full")).unwrap();
    let initial = vec![
        seg("u1", 1, "user", "first question"),
        seg("a1", 2, "assistant_final", "first answer"),
        seg("t1", 3, "tool_call", "hidden"),
    ];
    let initial_json = serde_json::to_string(&initial).unwrap();
    let revision = save_messages_if_revision(&conn, "p", &initial_json, 3, None)
        .unwrap()
        .unwrap();

    let upserts = vec![
        seg("a1", 2, "assistant_final", "edited answer"),
        seg("u2", 4, "user", "second question"),
    ];
    let outcome =
        patch_messages_if_revision(&conn, "p", &upserts, &["t1".to_string()], revision).unwrap();
    let PatchOutcome::Saved(next) = outcome else {
        panic!("unexpected {outcome:?}");
    };
    assert!(next > revision);

    let expected = vec![
        seg("u1", 1, "user", "first question"),
        seg("a1", 2, "assistant_final", "edited answer"),
        seg("u2", 4, "user", "second question"),
    ];
    let expected_json = serde_json::to_string(&expected).unwrap();
    save_messages(&conn, "f", &expected_json, 3).unwrap();

    let parse = |raw: String| serde_json::from_str::<serde_json::Value>(&raw).unwrap();
    assert_eq!(
        parse(load_messages(&conn, "p").unwrap()),
        parse(expected_json)
    );
    assert_eq!(indexed(&conn, "p"), indexed(&conn, "f"));
    assert_eq!(get_thread(&conn, "p").unwrap().unwrap().msg_count, 3);
}

#[test]
fn patch_rejects_stale_revision_and_legacy_threads_without_writing() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    upsert_thread(&conn, &thread("t", "T")).unwrap();
    let json = serde_json::to_string(&[seg("u1", 1, "user", "q")]).unwrap();
    let revision = save_messages_if_revision(&conn, "t", &json, 1, None)
        .unwrap()
        .unwrap();
    let edit = [seg("u1", 1, "user", "changed")];

    assert_eq!(
        patch_messages_if_revision(&conn, "t", &edit, &[], revision - 1).unwrap(),
        PatchOutcome::Conflict
    );
    assert_eq!(
        patch_messages_if_revision(&conn, "missing", &edit, &[], 0).unwrap(),
        PatchOutcome::Refused(PatchRefusal::LegacyFormat)
    );
    assert_eq!(
        patch_messages_if_revision(
            &conn,
            "t",
            &[serde_json::json!({"seqNo": 2})],
            &[],
            revision
        )
        .unwrap(),
        PatchOutcome::Refused(PatchRefusal::MissingId)
    );
    assert_eq!(load_messages(&conn, "t").unwrap(), json);
    assert_eq!(thread_content::revision(&conn, "t").unwrap(), revision);
}
