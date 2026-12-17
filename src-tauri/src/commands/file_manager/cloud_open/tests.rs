use super::cache::{self, CacheMeta};
use super::*;
use std::path::Path;
#[cfg(feature = "gui")]
use std::sync::atomic::Ordering;

const UUID_A: &str = "0123456789abcdef0123456789abcdef";
const UUID_B: &str = "fedcba9876543210fedcba9876543210";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn put_object(root: &Path, uuid: &str, name: &str, bytes: &[u8], revision: &str, used: i64) {
    let dir = cache::object_dir(root, uuid);
    std::fs::create_dir_all(&dir).unwrap();
    let part = dir.join(format!("req{}", cache::PART_SUFFIX));
    std::fs::write(&part, bytes).unwrap();
    cache::commit(root, uuid, &part, name, revision, used).unwrap();
}

#[test]
fn object_uuids_cannot_escape_the_cache_dir() {
    assert_eq!(
        cache::normalize_object_uuid(UUID_A).as_deref(),
        Some(UUID_A)
    );
    assert_eq!(
        cache::normalize_object_uuid("01234567-89AB-CDEF-0123-456789ABCDEF").as_deref(),
        Some(UUID_A)
    );
    for bad in [
        "",
        "..",
        "../0123456789abcdef0123456789abcd",
        "0123456789abcdef",
        "g123456789abcdef0123456789abcdef",
    ] {
        assert_eq!(cache::normalize_object_uuid(bad), None, "{bad}");
    }
}

#[test]
fn server_file_names_are_made_safe() {
    assert_eq!(cache::safe_file_name("报告.docx"), "报告.docx");
    assert_eq!(cache::safe_file_name("../../evil.docx"), "evil.docx");
    assert_eq!(cache::safe_file_name("a\\b\\c.txt"), "c.txt");
    assert_eq!(cache::safe_file_name("x<y>:z?.pdf"), "x_y__z_.pdf");
    assert_eq!(cache::safe_file_name("CON.txt"), "_CON.txt");
    assert_eq!(cache::safe_file_name("name.docx. . "), "name.docx");
    assert_eq!(cache::safe_file_name(".."), "file");
    assert_eq!(cache::safe_file_name(""), "file");
    let long = format!("{}.xlsx", "长".repeat(300));
    let safe = cache::safe_file_name(&long);
    assert!(safe.ends_with(".xlsx"));
    assert!(safe.chars().count() <= 120);
}

#[test]
fn actions_parse_strictly() {
    assert_eq!(parse_action("system"), Some(CloudOpenAction::System));
    assert_eq!(parse_action("reveal"), Some(CloudOpenAction::Reveal));
    assert_eq!(parse_action("none"), Some(CloudOpenAction::None));
    assert_eq!(parse_action("preview"), Some(CloudOpenAction::Preview));
    assert_eq!(
        parse_action("handler:abc"),
        Some(CloudOpenAction::Handler("abc".into()))
    );
    for bad in ["", "handler:", "app", "SYSTEM", "external:word", "PREVIEW"] {
        assert_eq!(parse_action(bad), None, "{bad}");
    }
    assert!(CloudOpenAction::System.launches());
    assert!(!CloudOpenAction::Reveal.launches());
    // 预览不把文件交给别的程序，不走可执行文件拦截（另有媒体类型门）。
    assert!(!CloudOpenAction::Preview.launches());
}

#[test]
fn request_ids_are_short_and_plain() {
    assert!(is_valid_request_id("co-1730000000000-ab12"));
    assert!(!is_valid_request_id(""));
    assert!(!is_valid_request_id("../x"));
    assert!(!is_valid_request_id(&"a".repeat(MAX_REQUEST_ID_LEN + 1)));
}

#[test]
fn remote_metadata_becomes_a_cache_revision() {
    let remote =
        fetch::remote_for_tests("a.docx", "file", 42, Some("2026-10-28T10:00:00")).unwrap();
    assert_eq!(remote.revision, "2026-10-28T10:00:00|42");
    let doc = fetch::remote_for_tests("会议纪要", "doc", 3, None).unwrap();
    assert_eq!(doc.name, "会议纪要.md");
    assert!(fetch::remote_for_tests("dir", "folder", 0, None).is_none());
}

#[test]
fn unchanged_objects_are_reused_and_changed_ones_are_not() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    put_object(root, UUID_A, "a.docx", b"hello", "r1|5", 1);
    let hit = cache::lookup(root, UUID_A, "r1|5", 2).expect("cache hit");
    assert_eq!(std::fs::read(&hit).unwrap(), b"hello");
    assert_eq!(cache::read_meta(root, UUID_A).unwrap().last_used_ms, 2);
    assert!(
        cache::lookup(root, UUID_A, "r2|5", 3).is_none(),
        "new revision must re-download"
    );
    // 文件被外部改小（本地副本被改过）也不复用。
    std::fs::write(&hit, b"hi").unwrap();
    assert!(cache::lookup(root, UUID_A, "r1|5", 4).is_none());
}

#[test]
fn committing_a_new_version_replaces_the_old_file() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    put_object(root, UUID_A, "old.docx", b"v1", "r1|2", 1);
    put_object(root, UUID_A, "new.docx", b"v22", "r2|3", 2);
    let names: Vec<_> = std::fs::read_dir(cache::object_dir(root, UUID_A))
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["new.docx".to_string()]);
    assert_eq!(
        cache::read_meta(root, UUID_A),
        Some(CacheMeta {
            file_name: "new.docx".into(),
            revision: "r2|3".into(),
            size_bytes: 3,
            last_used_ms: 2,
        })
    );
}

#[test]
fn lru_eviction_keeps_the_object_just_opened() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    put_object(root, UUID_A, "a.bin", &[0; 10], "a", 1);
    put_object(root, UUID_B, "b.bin", &[0; 10], "b", 5);
    // 上限 15：要删一个；最久没用的是 A，但 A 是刚打开的，只能删 B。
    assert_eq!(cache::evict_lru(root, &[UUID_A.to_string()], 15), 1);
    assert!(cache::object_dir(root, UUID_A).is_dir());
    assert!(!cache::object_dir(root, UUID_B).exists());
    assert!(cache::read_meta(root, UUID_B).is_none());
    // 未超限不删。
    assert_eq!(cache::evict_lru(root, &[UUID_B.to_string()], 100), 0);
}

#[test]
fn lru_eviction_keeps_objects_with_live_preview_tokens() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let uuid_c = "33333333333333333333333333333333";
    put_object(root, UUID_A, "a.pdf", &[0; 10], "a", 1);
    put_object(root, UUID_B, "b.mp4", &[0; 10], "b", 2);
    put_object(root, uuid_c, "c.bin", &[0; 10], "c", 9);
    // 上限 15：要删两个。A 最久没用但还在预览（活 token），C 是刚打开的，只能删 B。
    let keep = vec![UUID_A.to_string(), uuid_c.to_string()];
    assert_eq!(cache::evict_lru(root, &keep, 15), 1);
    assert!(cache::object_dir(root, UUID_A).is_dir());
    assert!(!cache::object_dir(root, UUID_B).exists());
    assert!(cache::object_dir(root, uuid_c).is_dir());
}

#[test]
fn preview_action_rejects_types_outside_the_media_gate() {
    assert_eq!(
        preview_media_type("t", &CloudOpenAction::Preview, "a.pdf").unwrap(),
        Some("application/pdf")
    );
    assert_eq!(
        preview_media_type("t", &CloudOpenAction::System, "a.exe").unwrap(),
        None,
        "其它动作不过媒体类型门"
    );
    for name in ["page.html", "icon.svg", "setup.exe", "noext"] {
        let error = preview_media_type("t", &CloudOpenAction::Preview, name).unwrap_err();
        assert_eq!(error.code, codes::CLOUD_PREVIEW_UNSUPPORTED, "{name}");
    }
}

#[test]
fn startup_prune_removes_stale_and_leftover_objects() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let now = 100 * DAY_MS;
    put_object(root, UUID_A, "old.pdf", b"x", "a", now - 8 * DAY_MS);
    put_object(root, UUID_B, "fresh.pdf", b"x", "b", now - DAY_MS);
    // 上次中断的下载：只有目录和 .part，没有元数据。
    let leftover = "11111111111111111111111111111111";
    std::fs::create_dir_all(cache::object_dir(root, leftover)).unwrap();
    std::fs::write(cache::object_dir(root, leftover).join("x.part"), b"x").unwrap();
    // 孤立的元数据。
    std::fs::write(root.join("22222222222222222222222222222222.json"), b"{}").unwrap();

    assert_eq!(cache::prune_stale(root, now, STALE_AFTER_MS), 2);
    assert!(!cache::object_dir(root, UUID_A).exists());
    assert!(cache::object_dir(root, UUID_B).is_dir());
    assert!(!cache::object_dir(root, leftover).exists());
    assert!(!root.join("22222222222222222222222222222222.json").exists());
}

#[test]
fn prune_of_missing_root_is_a_no_op() {
    let tmp = tempfile::tempdir().unwrap();
    assert_eq!(
        cache::prune_stale(&tmp.path().join("missing"), 0, STALE_AFTER_MS),
        0
    );
}

/// 取消走图形版的 `cloud_open_cancel` 命令，随它门控。
#[cfg(feature = "gui")]
#[tokio::test]
async fn cancel_flags_only_the_matching_request() {
    let (registered, flag) = InFlight::register("co-test-1");
    assert!(!cloud_open_cancel("co-other".into()).await.unwrap());
    assert!(cloud_open_cancel("co-test-1".into()).await.unwrap());
    assert!(flag.load(Ordering::SeqCst));
    drop(registered);
    assert!(!cloud_open_cancel("co-test-1".into()).await.unwrap());
}

#[test]
fn cache_lives_under_user_cache_dir() {
    let root = cache::cache_root(Path::new("/u"));
    assert!(root.ends_with(Path::new(crate::state::paths::CACHE).join(cache::CLOUD_OPEN_DIR)));
}

#[test]
fn download_errors_keep_redirect_codes_and_map_generic_failure() {
    use crate::commands::file_manager::cloud_drive::codes as drive;
    let generic = fetch::as_open_error(SerializableError::new(
        drive::CLOUD_DRIVE_DOWNLOAD_FAILED,
        "x",
    ));
    assert_eq!(generic.code, codes::CLOUD_OPEN_FAILED);
    for code in [
        drive::CLOUD_DRIVE_REDIRECT_INSECURE,
        drive::CLOUD_DRIVE_REDIRECT_BLOCKED,
    ] {
        let kept = fetch::as_open_error(SerializableError::new(code, "redirect rejected"));
        assert_eq!(kept.code, code, "重定向拒绝原样交给前端");
    }
}
