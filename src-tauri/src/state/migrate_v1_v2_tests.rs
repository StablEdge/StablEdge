//! `migrate_legacy_to_container` 的回归测试：marker 只在全程成功时写、部分产物可续写、失败走状态旁路。

use super::*;
use tempfile::tempdir;

#[test]
fn migrate_legacy_to_container_writes_marker_only_on_success() {
    let dir = tempdir().expect("tempdir");
    let config_dir = dir.path();
    let user_root = config_dir.join("user_root_a");
    let conversations_dir = user_root.join("conversations");
    std::fs::create_dir_all(&conversations_dir).unwrap();

    let old_data = config_dir.join("data");
    let old_conversations = old_data.join("conversations");
    std::fs::create_dir_all(&old_conversations).unwrap();
    std::fs::write(
        old_conversations.join("threads.json"),
        "[{\"id\":\"t-1\",\"name\":\"x\"}]",
    )
    .unwrap();

    migrate_legacy_to_container(config_dir, &user_root, &conversations_dir);

    let marker = user_root.join(".migrated_v2");
    assert!(marker.exists(), "marker must be written on clean run");
    assert!(
        !user_root.join(".migration_v2_status").exists(),
        "status side-channel must not exist when failures==0"
    );
    assert!(conversations_dir.join("t-1").join("meta.json").exists());
}

#[test]
fn migrate_legacy_to_container_resumes_partial_artifacts() {
    let dir = tempdir().expect("tempdir");
    let config_dir = dir.path();
    let user_root = config_dir.join("user_root_resume");
    let conversations_dir = user_root.join("conversations");
    std::fs::create_dir_all(&conversations_dir).unwrap();

    let thread_dir = conversations_dir.join("t-1");
    std::fs::create_dir_all(thread_dir.join("in")).unwrap();
    std::fs::create_dir_all(thread_dir.join("out")).unwrap();
    std::fs::write(
        thread_dir.join("meta.json"),
        "{\"id\":\"t-1\",\"name\":\"x\"}",
    )
    .unwrap();

    let old_data = config_dir.join("data");
    let old_conversations = old_data.join("conversations");
    std::fs::create_dir_all(&old_conversations).unwrap();
    std::fs::write(
        old_conversations.join("threads.json"),
        "[{\"id\":\"t-1\",\"name\":\"x\"}]",
    )
    .unwrap();
    std::fs::write(
        old_conversations.join("t-1.json"),
        "[{\"role\":\"user\",\"content\":\"hi\"}]",
    )
    .unwrap();
    std::fs::write(
        old_conversations.join("t-1_outputs.json"),
        "[{\"file\":\"a.png\"}]",
    )
    .unwrap();

    migrate_legacy_to_container(config_dir, &user_root, &conversations_dir);

    let segments = thread_dir.join("segments.json");
    assert!(
        segments.exists(),
        "segments.json must be backfilled even when meta.json already exists"
    );
    let segments_body = std::fs::read_to_string(&segments).unwrap();
    assert!(
        segments_body.contains("hi"),
        "segments must be copied from old t-1.json: {segments_body}"
    );

    let manifest = thread_dir.join("out").join("manifest.json");
    assert!(
        manifest.exists(),
        "out/manifest.json must be backfilled when missing"
    );
    let manifest_body = std::fs::read_to_string(&manifest).unwrap();
    assert!(
        manifest_body.contains("a.png"),
        "manifest must be copied from old t-1_outputs.json: {manifest_body}"
    );

    assert!(
        user_root.join(".migrated_v2").exists(),
        "marker must be written after backfill succeeds"
    );
    assert!(
        !user_root.join(".migration_v2_status").exists(),
        "status side-channel must be absent on clean retry"
    );

    std::fs::remove_file(&segments).unwrap();
    std::fs::remove_file(old_conversations.join("t-1.json")).unwrap();
    migrate_legacy_to_container(config_dir, &user_root, &conversations_dir);
    assert!(
        !segments.exists(),
        "marker present must short-circuit migration; segments must NOT be re-touched"
    );
}

#[test]
fn migrate_legacy_to_container_skips_marker_on_failure() {
    let dir = tempdir().expect("tempdir");
    let config_dir = dir.path();
    let user_root = config_dir.join("user_root_b");
    let conversations_dir = user_root.join("conversations");
    std::fs::create_dir_all(&conversations_dir).unwrap();

    let old_data = config_dir.join("data");
    let old_conversations = old_data.join("conversations");
    std::fs::create_dir_all(&old_conversations).unwrap();
    std::fs::write(old_conversations.join("threads.json"), b"NOT-VALID-JSON{{").unwrap();

    migrate_legacy_to_container(config_dir, &user_root, &conversations_dir);

    let marker = user_root.join(".migrated_v2");
    let status = user_root.join(".migration_v2_status");
    assert!(
        !marker.exists(),
        "marker MUST NOT be written when any phase failed (would suppress retry)"
    );
    assert!(
        status.exists(),
        "status side-channel must surface the failure"
    );

    let body = std::fs::read_to_string(&status).unwrap();
    assert!(
        body.contains("failures="),
        "status must include failure count: {body}"
    );
    assert!(
        body.contains("last_error="),
        "status must surface last error: {body}"
    );
}
