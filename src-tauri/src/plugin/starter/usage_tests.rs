use super::*;

const NOW: i64 = 1_800_000_000_000;

#[test]
fn record_use_skips_writes_within_interval() {
    let mut usage = LastUsed::new();
    assert!(record_use(&mut usage, "com.a", NOW));
    assert!(!record_use(
        &mut usage,
        "com.a",
        NOW + TOUCH_MIN_INTERVAL_MS - 1
    ));
    assert_eq!(usage["com.a"], NOW);
    assert!(record_use(&mut usage, "com.a", NOW + TOUCH_MIN_INTERVAL_MS));
    // 时钟回拨：记录比现在还新时照样覆盖，免得卡住。
    assert!(record_use(&mut usage, "com.a", NOW));
    assert_eq!(usage["com.a"], NOW);
}

#[test]
fn record_use_drops_the_oldest_beyond_cap() {
    let mut usage: LastUsed = (0..MAX_TRACKED_PLUGINS as i64)
        .map(|index| (format!("com.p{index}"), NOW + index))
        .collect();
    assert!(record_use(&mut usage, "com.new", NOW + 10_000));
    assert_eq!(usage.len(), MAX_TRACKED_PLUGINS);
    assert!(!usage.contains_key("com.p0"));
    assert!(usage.contains_key("com.new"));
}

#[test]
fn touch_persists_and_ignores_reserved_ids() {
    let dir = tempfile::tempdir().unwrap();
    touch(dir.path(), "com.a", NOW);
    touch(
        dir.path(),
        crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID,
        NOW,
    );
    let usage = read_file(dir.path());
    assert_eq!(usage.len(), 1);
    assert_eq!(usage["com.a"], NOW);
}

#[test]
fn unreadable_usage_file_counts_as_empty() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(STARTER_USAGE_FILE), b"not json").unwrap();
    assert!(read_file(dir.path()).is_empty());
    touch(dir.path(), "com.a", NOW);
    assert_eq!(read_file(dir.path())["com.a"], NOW);
}

#[test]
fn agent_runs_count_only_accepted_rows() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE plugin_agent_run (plugin_id TEXT, outcome TEXT, created_at INTEGER);
         INSERT INTO plugin_agent_run VALUES ('com.a', 'accepted', 5), ('com.a', 'accepted', 9),
             ('com.a', 'rejected', 20), ('com.b', 'rejected', 30);",
    )
    .unwrap();
    let runs = last_agent_runs(&conn).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs["com.a"], 9);

    let mut usage = LastUsed::from([("com.a".to_owned(), 7), ("com.c".to_owned(), 1)]);
    merge_latest(&mut usage, runs);
    assert_eq!(usage["com.a"], 9);
    assert_eq!(usage["com.c"], 1);
}

#[test]
fn plugins_order_by_recent_use_then_install_time_then_id() {
    let usage = LastUsed::from([("com.old".to_owned(), 10), ("com.recent".to_owned(), 50)]);
    let mut items = vec![
        ("com.never-b", 100),
        ("com.old", 300),
        ("com.never-a", 100),
        ("com.never-new", 200),
        ("com.recent", 1),
    ];
    order_by_recent_use(&mut items, &usage, |item| (item.0, item.1));
    let ids: Vec<&str> = items.iter().map(|item| item.0).collect();
    assert_eq!(
        ids,
        [
            "com.recent",
            "com.old",
            "com.never-new",
            "com.never-a",
            "com.never-b"
        ]
    );
}
