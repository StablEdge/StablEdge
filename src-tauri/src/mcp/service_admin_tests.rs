use super::*;

fn draft(name: &str) -> McpServerDraft {
    let mut draft = McpServerDraft::named(name);
    draft.command = Some("node".into());
    draft
}

#[test]
fn new_records_start_disabled_with_fingerprint() {
    for source in [SOURCE_MANUAL, SOURCE_IMPORT] {
        let record = new_record(draft("x"), source, &SearchPath::default());
        assert!(!record.enabled, "{source} records must start disabled");
        assert!(record.launch_fingerprint.is_some());
        assert_eq!(record.source, source);
    }
}

/// 导入落库后是停用；编辑已有服务器（update_config，即 upsert 的更新分支）不改 enabled。
#[test]
fn imported_rows_are_disabled_and_edits_keep_enabled() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();

    let imported = new_record(draft("imp"), SOURCE_IMPORT, &SearchPath::default());
    store::insert(&conn, &imported).unwrap();
    assert!(!store::require(&conn, &imported.id).unwrap().enabled);

    let mut edited = draft("imp");
    edited.args = vec!["--changed".into()];
    let fp = fingerprint_for(&edited, &SearchPath::default());
    store::update_config(&conn, &imported.id, &edited, Some(&fp), 2).unwrap();
    assert!(!store::require(&conn, &imported.id).unwrap().enabled);

    store::set_enabled(&conn, &imported.id, true, 3).unwrap();
    edited.args = vec!["--again".into()];
    let fp = fingerprint_for(&edited, &SearchPath::default());
    store::update_config(&conn, &imported.id, &edited, Some(&fp), 4).unwrap();
    let after = store::require(&conn, &imported.id).unwrap();
    assert!(after.enabled, "editing must not reset enabled");
    assert_eq!(after.draft.args, vec!["--again"]);
}
