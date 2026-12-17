use super::*;

fn request(mode: &str, content: &str) -> ReportWriteRequest {
    ReportWriteRequest {
        thread_id: "thread-1".to_string(),
        worker_id: "toolu_01".to_string(),
        content: content.to_string(),
        mode: mode.to_string(),
    }
}

#[test]
fn append_then_replace_rewrites_report() {
    let dir = tempfile::tempdir().unwrap();
    let first = write_report(dir.path(), &request(MODE_APPEND, "# 标题\n")).unwrap();
    let second = write_report(dir.path(), &request(MODE_APPEND, "正文\n")).unwrap();
    assert_eq!(first.path, second.path);
    assert_eq!(
        std::fs::read_to_string(&second.path).unwrap(),
        "# 标题\n正文\n"
    );
    assert_eq!(second.bytes, "# 标题\n正文\n".len());

    let replaced = write_report(dir.path(), &request(MODE_REPLACE, "新\n")).unwrap();
    assert_eq!(std::fs::read_to_string(&replaced.path).unwrap(), "新\n");
    let expected = dir
        .path()
        .join("thread-1")
        .join(SUBAGENT_REPORTS_DIR)
        .join("toolu_01.md");
    assert_eq!(PathBuf::from(&replaced.path), expected);
}

#[test]
fn delete_removes_report_and_tolerates_missing() {
    let dir = tempfile::tempdir().unwrap();
    let written = write_report(dir.path(), &request(MODE_APPEND, "残留\n")).unwrap();
    let delete = ReportDeleteRequest {
        thread_id: "thread-1".to_string(),
        worker_id: "toolu_01".to_string(),
    };
    assert!(delete_report(dir.path(), &delete).unwrap().deleted);
    assert!(!PathBuf::from(&written.path).exists());
    assert!(!delete_report(dir.path(), &delete).unwrap().deleted);
    let escape = ReportDeleteRequest {
        thread_id: "thread-1".to_string(),
        worker_id: "../x".to_string(),
    };
    assert!(delete_report(dir.path(), &escape).is_err());
}

#[test]
fn rejects_path_like_ids_and_unknown_mode() {
    let dir = tempfile::tempdir().unwrap();
    for bad in ["../x", "a/b", "a\\b", ".hidden", "", "c:x"] {
        let mut req = request(MODE_APPEND, "x");
        req.worker_id = bad.to_string();
        let error = write_report(dir.path(), &req).unwrap_err().to_string();
        assert!(error.contains(ERROR_INVALID_ID), "{bad}: {error}");
    }
    let error = write_report(dir.path(), &request("prepend", "x"))
        .unwrap_err()
        .to_string();
    assert!(error.contains(ERROR_INVALID_MODE));
}

#[test]
fn rejects_report_over_size_limit() {
    let dir = tempfile::tempdir().unwrap();
    let big = "a".repeat(MAX_REPORT_BYTES);
    write_report(dir.path(), &request(MODE_REPLACE, &big)).unwrap();
    let error = write_report(dir.path(), &request(MODE_APPEND, "b"))
        .unwrap_err()
        .to_string();
    assert!(error.contains(ERROR_TOO_LARGE));
}

#[test]
fn unreadable_existing_report_fails_instead_of_being_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let path = report_path(dir.path(), "thread-1", "toolu_01").unwrap();
    // 报告位置被目录占住：追加与覆盖都必须报错，不能当成空报告重写。
    std::fs::create_dir_all(&path).unwrap();
    assert!(write_report(dir.path(), &request(MODE_APPEND, "x")).is_err());
    assert!(write_report(dir.path(), &request(MODE_REPLACE, "x")).is_err());
    assert!(path.is_dir());
}

#[test]
fn worktree_subagents_read_as_their_parent_thread() {
    let parent_of = |id: &str| (id == "worktree-abc").then(|| "thread-1".to_string());
    assert_eq!(reader_thread_via("worktree-abc", parent_of), "thread-1");
    assert_eq!(reader_thread_via("thread-2", parent_of), "thread-2");
    // 未登记的工作树作用域不会被当成任何对话的父对话。
    assert_eq!(reader_thread("worktree-missing"), "worktree-missing");
}

#[test]
fn owner_thread_only_matches_reports_dir() {
    let root = Path::new("/conv");
    let report = root.join("t1").join(SUBAGENT_REPORTS_DIR).join("w.md");
    assert_eq!(report_owner_thread(root, &report).as_deref(), Some("t1"));
    assert_eq!(
        report_owner_thread(root, &root.join("t1").join(SUBAGENT_REPORTS_DIR)).as_deref(),
        Some("t1")
    );
    assert_eq!(
        report_owner_thread(root, &root.join("t1").join("in").join("a.png")),
        None
    );
    assert_eq!(report_owner_thread(root, Path::new("/other/t1")), None);
}
