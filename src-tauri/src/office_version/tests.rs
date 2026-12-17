use super::constants::{DEFAULT_MAX_OFFICE_VERSIONS, PRE_RESTORE_ACTION_NAME};
use super::{
    list_all_versions, list_versions, record_current_version, restore_version, OfficeVersionRecord,
    OfficeVersionRecordInput,
};
use std::path::Path;

const THREAD_ID: &str = "thread-test";
const OTHER_THREAD_ID: &str = "thread-other";
const MANUAL_THREAD_ID: &str = "office-manual";
const TOOL_NAME: &str = "office_version";
const ACTION_NAME: &str = "checkpoint";

fn record(user_root: &Path, file: &Path, thread_id: &str) -> OfficeVersionRecord {
    record_current_version(
        user_root,
        OfficeVersionRecordInput {
            path: file.to_string_lossy().to_string(),
            thread_id: thread_id.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: TOOL_NAME.to_string(),
            action_name: ACTION_NAME.to_string(),
            before_hash: None,
        },
    )
    .expect("record")
    .expect("office record")
}

#[test]
fn records_and_restores_office_version() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    std::fs::create_dir_all(&user_root).expect("user root");
    let file = temp.path().join("deck.pptx");
    std::fs::write(&file, b"first").expect("write first");

    let input = OfficeVersionRecordInput {
        path: file.to_string_lossy().to_string(),
        thread_id: THREAD_ID.to_string(),
        turn_id: None,
        tool_call_id: None,
        tool_name: TOOL_NAME.to_string(),
        action_name: ACTION_NAME.to_string(),
        before_hash: None,
    };
    let record = record_current_version(&user_root, input)
        .expect("record")
        .expect("office record");

    std::fs::write(&file, b"second").expect("write second");
    let versions = list_versions(&user_root, THREAD_ID, &file.to_string_lossy()).expect("list");
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].version_id, record.version_id);

    let restored = restore_version(
        &user_root,
        THREAD_ID,
        &file.to_string_lossy(),
        &record.version_id,
    )
    .expect("restore");
    assert!(restored.restored);
    assert_eq!(std::fs::read(&file).expect("read restored"), b"first");
}

#[test]
fn restore_snapshots_current_content_first_and_can_be_undone() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"first").expect("write first");
    let first = record(&user_root, &file, THREAD_ID);
    std::fs::write(&file, b"edited by agent").expect("write second");

    let restored = restore_version(&user_root, THREAD_ID, &path, &first.version_id).expect("r");
    assert!(restored.restored);
    assert_eq!(std::fs::read(&file).expect("read"), b"first");
    let pre_id = restored.pre_restore_version_id.expect("pre-restore id");
    let versions = list_versions(&user_root, THREAD_ID, &path).expect("list");
    let pre = versions
        .iter()
        .find(|v| v.version_id == pre_id)
        .expect("pre");
    assert_eq!(pre.action_name, PRE_RESTORE_ACTION_NAME);

    // 撤回本次恢复：恢复到 pre_restore 快照。
    restore_version(&user_root, THREAD_ID, &path, &pre_id).expect("undo");
    assert_eq!(std::fs::read(&file).expect("read"), b"edited by agent");
}

#[test]
fn restoring_identical_content_does_not_add_pre_restore_version() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("doc.docx");
    let path = file.to_string_lossy().to_string();
    std::fs::write(&file, b"same").expect("write");
    let only = record(&user_root, &file, THREAD_ID);

    let restored = restore_version(&user_root, THREAD_ID, &path, &only.version_id).expect("r");
    assert!(restored.restored);
    assert!(restored.pre_restore_version_id.is_none());
    assert_eq!(
        list_versions(&user_root, THREAD_ID, &path)
            .expect("list")
            .len(),
        1
    );
}

#[test]
fn restoring_oldest_version_at_capacity_still_succeeds() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("book.xlsx");
    let path = file.to_string_lossy().to_string();
    let mut oldest = None;
    for index in 0..DEFAULT_MAX_OFFICE_VERSIONS {
        std::fs::write(&file, format!("v{index}")).expect("write");
        let rec = record(&user_root, &file, THREAD_ID);
        oldest.get_or_insert(rec.version_id);
    }
    std::fs::write(&file, b"latest").expect("write latest");

    let oldest = oldest.expect("oldest");
    let restored = restore_version(&user_root, THREAD_ID, &path, &oldest).expect("restore");
    assert!(restored.restored);
    assert_eq!(std::fs::read(&file).expect("read"), b"v0");
    let versions = list_versions(&user_root, THREAD_ID, &path).expect("list");
    assert_eq!(versions.len(), DEFAULT_MAX_OFFICE_VERSIONS);
    assert!(versions
        .iter()
        .any(|v| Some(&v.version_id) == restored.pre_restore_version_id.as_ref()));
}

#[test]
fn list_all_versions_merges_threads_for_same_file_only() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    let other_file = temp.path().join("other.pptx");
    std::fs::write(&file, b"a").expect("write");
    std::fs::write(&other_file, b"x").expect("write other");
    record(&user_root, &file, MANUAL_THREAD_ID);
    std::fs::write(&file, b"b").expect("write");
    record(&user_root, &file, THREAD_ID);
    std::fs::write(&file, b"c").expect("write");
    record(&user_root, &file, OTHER_THREAD_ID);
    record(&user_root, &other_file, THREAD_ID);

    let all = list_all_versions(&user_root, &file.to_string_lossy()).expect("list all");
    let threads: Vec<&str> = all.iter().map(|v| v.thread_id.as_str()).collect();
    assert_eq!(all.len(), 3);
    assert!(threads.contains(&MANUAL_THREAD_ID));
    assert!(threads.contains(&THREAD_ID));
    assert!(threads.contains(&OTHER_THREAD_ID));
    assert!(all
        .windows(2)
        .all(|w| w[0].created_at_ms >= w[1].created_at_ms));
}

#[test]
fn list_all_versions_is_empty_without_cache_and_skips_broken_metadata() {
    let temp = tempfile::tempdir().expect("tempdir");
    let user_root = temp.path().join("user");
    let file = temp.path().join("deck.pptx");
    std::fs::write(&file, b"a").expect("write");
    let path = file.to_string_lossy().to_string();
    assert!(list_all_versions(&user_root, &path)
        .expect("empty")
        .is_empty());

    let good = record(&user_root, &file, THREAD_ID);
    let bad = record(&user_root, &file, OTHER_THREAD_ID);
    let bad_meta = list_versions(&user_root, OTHER_THREAD_ID, &path).expect("list");
    assert_eq!(bad_meta[0].version_id, bad.version_id);
    let meta_dir = user_root
        .join(crate::state::paths::CACHE)
        .join(super::constants::OFFICE_VERSIONS_SUBDIR)
        .join(OTHER_THREAD_ID);
    for entry in walk_json(&meta_dir) {
        std::fs::write(entry, b"{broken").expect("corrupt");
    }

    let all = list_all_versions(&user_root, &path).expect("list all");
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].version_id, good.version_id);
}

fn walk_json(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).expect("read dir").flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(walk_json(&path));
        } else if path.extension().and_then(|e| e.to_str()) == Some("json") {
            out.push(path);
        }
    }
    out
}

#[test]
fn ignores_non_office_files() {
    let temp = tempfile::tempdir().expect("tempdir");
    let file = temp.path().join("notes.txt");
    std::fs::write(&file, b"text").expect("write text");

    let record = record_current_version(
        temp.path(),
        OfficeVersionRecordInput {
            path: file.to_string_lossy().to_string(),
            thread_id: THREAD_ID.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: TOOL_NAME.to_string(),
            action_name: ACTION_NAME.to_string(),
            before_hash: None,
        },
    )
    .expect("record");

    assert!(record.is_none());
}
