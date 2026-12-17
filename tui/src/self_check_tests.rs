use super::*;

#[test]
fn only_the_matching_reply_counts() {
    assert!(match_reply(r#"{"event":"stream","data":{}}"#, 0).is_none());
    assert!(match_reply(r#"{"id":1,"result":{}}"#, 0).is_none());
    assert!(match_reply("not json", 0).is_none());
    let ok = match_reply(r#"{"id":0,"result":{"self_check":true}}"#, 0);
    assert!(matches!(ok, Some(Ok(ref v)) if is_self_check_host(v)));
    let err = match_reply(r#"{"id":1,"error":{"code":"X","message":"m"}}"#, 1);
    assert!(matches!(err, Some(Err(ref e)) if e.contains('m')));
}

#[test]
fn only_a_self_check_host_passes() {
    assert!(is_self_check_host(&json!({"self_check": true})));
    assert!(!is_self_check_host(&json!({"self_check": false})));
    assert!(!is_self_check_host(&json!({"embedded": true})));
    assert!(!is_self_check_host(&json!({})));
}

#[test]
fn missing_bridge_file_fails_fast() {
    let missing = std::env::temp_dir().join("stabledge-tui-self-check-test-missing.json");
    let deadline = Instant::now() + POLL_INTERVAL;
    let mut connection = None;
    let error = check(&missing, deadline, &mut connection, || Ok(())).unwrap_err();
    assert!(error.contains("桥文件"));
    assert!(connection.is_none());
}

#[test]
fn a_host_that_exits_before_the_bridge_fails_at_once() {
    let missing = std::env::temp_dir().join("stabledge-tui-self-check-test-exited.json");
    let started = Instant::now();
    let deadline = started + SELF_CHECK_TIMEOUT;
    let mut connection = None;
    let error = check(&missing, deadline, &mut connection, || {
        Err(exit_text(Some(3)))
    });
    assert!(error.unwrap_err().contains('3'));
    assert!(started.elapsed() < SELF_CHECK_TIMEOUT);
    assert!(exit_text(None).contains(NO_EXIT_CODE));
}

#[test]
fn dir_name_carries_prefix_pid_and_time() {
    let name = dir_name(42, 1_700_000_000_000);
    assert!(name.starts_with(SELF_CHECK_DIR_PREFIX));
    assert!(name.ends_with("42-1700000000000"));
}

#[test]
fn only_old_dirs_are_stale() {
    let now = SystemTime::now();
    assert!(!is_stale(now, now));
    assert!(!is_stale(now - STALE_AFTER / 2, now));
    assert!(is_stale(now - STALE_AFTER * 2, now));
    // 修改时间在未来（时钟回拨）不算过期。
    assert!(!is_stale(now + STALE_AFTER, now));
}

#[test]
fn sweep_keeps_fresh_and_unrelated_entries() {
    let temp = std::env::temp_dir().join(format!(
        "{SELF_CHECK_DIR_PREFIX}sweep-test-{}",
        std::process::id()
    ));
    let fresh = temp.join(dir_name(1, 1));
    let unrelated = temp.join("other-dir");
    std::fs::create_dir_all(&fresh).unwrap();
    std::fs::create_dir_all(&unrelated).unwrap();
    sweep_stale(&temp);
    assert!(fresh.is_dir());
    assert!(unrelated.is_dir());
    std::fs::remove_dir_all(&temp).unwrap();
}

#[test]
fn isolated_root_is_created_empty_and_removed() {
    let temp = std::env::temp_dir();
    let root = IsolatedRoot::create(&temp).unwrap();
    let path = root.path().to_path_buf();
    assert!(path.is_dir());
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    assert!(name.starts_with(SELF_CHECK_DIR_PREFIX));
    let bridge = bridge_file_in(&path);
    std::fs::create_dir_all(bridge.parent().unwrap()).unwrap();
    std::fs::write(&bridge, "{}").unwrap();
    root.remove(Instant::now() + CLEANUP_BUDGET);
    assert!(!path.exists());
}
