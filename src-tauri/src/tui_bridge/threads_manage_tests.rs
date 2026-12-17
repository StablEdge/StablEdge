use serde_json::{json, Value};

use super::*;
use crate::tui_bridge::protocol::reply_line;

fn thread(title: &str) -> ThreadInfo {
    serde_json::from_value(json!({
        "id": "thread-a", "title": title, "created_at": 1, "updated_at": 2, "is_pinned": false,
        "msg_count": 7, "token_count": 0, "summary": null, "workspace_uuid": null, "cache_epoch": 1,
        "history_trim_fingerprint": "", "structure_fingerprint": "", "scope_fingerprint": "",
        "model_config_fingerprint": "", "cache_boundary_pending": null, "usage_segment_id": null,
        "mode_signature": null, "forked_from": null, "archived_at": null,
    }))
    .expect("thread info")
}

fn error_line(error: BridgeError) -> Value {
    serde_json::from_str(&reply_line(1, &Err(error))).expect("reply json")
}

#[test]
fn capability_and_method_literals_are_fixed() {
    // tui `protocol/threads_manage.rs` 逐字照抄；两边各有一条单测钉住。
    let all = [
        "threads.rename",
        "threads.delete",
        "threads.export",
        "threads.fork",
    ];
    assert_eq!(capabilities(), all);
    for method in all {
        assert!(handles(method), "{method}");
    }
    for method in ["threads.list", "threads.forkx", "threads.renamex"] {
        assert!(!handles(method), "{method}");
    }
    assert_eq!(names::codes::EXPORT_FAILED, "TUI_BRIDGE_EXPORT_FAILED");
    assert_eq!(names::codes::FORK_REFUSED, "TUI_BRIDGE_FORK_REFUSED");
}

#[test]
fn titles_are_trimmed_and_clipped_like_the_sidebar() {
    assert_eq!(clip_title("  新标题  "), "新标题");
    let long = "字".repeat(MAX_TITLE_CHARS + 5);
    assert_eq!(clip_title(&long).chars().count(), MAX_TITLE_CHARS);
}

#[test]
fn delete_without_confirm_is_refused_with_thread_summary() {
    let line = error_line(confirm_required(&thread("周报"), true));
    let error = &line["error"];
    assert_eq!(error["code"], "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED");
    assert_eq!(error["message_key"], text_keys::DELETE_CONFIRM);
    assert_eq!(error["params"]["title"], "周报");
    assert_eq!(error[FIELD_THREAD]["id"], "thread-a");
    assert_eq!(error[FIELD_THREAD]["msg_count"], 7);
    assert_eq!(error[FIELD_THREAD]["updated_at"], 2);
    assert_eq!(error[FIELD_THREAD]["busy"], true);
    assert!(error["message"]
        .as_str()
        .is_some_and(|text| text.contains("周报")));
}

#[test]
fn missing_threads_and_failed_exports_carry_keys() {
    let line = error_line(not_found());
    assert_eq!(line["error"]["code"], codes::NOT_FOUND);
    assert_eq!(line["error"]["message_key"], text_keys::THREAD_NOT_FOUND);
    let line = error_line(export_failed("disk full"));
    assert_eq!(line["error"]["code"], "TUI_BRIDGE_EXPORT_FAILED");
    assert_eq!(line["error"]["params"]["error"], "disk full");
    for key in [
        text_keys::THREAD_NOT_FOUND,
        text_keys::DELETE_CONFIRM,
        text_keys::EXPORT_FAILED,
    ] {
        assert_ne!(render(key, &[("title", "x"), ("error", "y")]), key);
    }
}

#[test]
fn duplicate_names_get_numbered_suffixes() {
    assert_eq!(candidate_name("a-20261106.md", 1), "a-20261106.md");
    assert_eq!(candidate_name("a-20261106.md", 2), "a-20261106-2.md");
    assert_eq!(candidate_name("noext", 3), "noext-3");
    let dir = tempfile::tempdir().expect("temp dir");
    let first = write_new_file(dir.path(), "t.md", "one").expect("first");
    let second = write_new_file(dir.path(), "t.md", "two").expect("second");
    assert_eq!(first.file_name().and_then(|n| n.to_str()), Some("t.md"));
    assert_eq!(second.file_name().and_then(|n| n.to_str()), Some("t-2.md"));
    assert_eq!(std::fs::read_to_string(first).expect("read"), "one");
    assert_eq!(std::fs::read_to_string(second).expect("read"), "two");
}
