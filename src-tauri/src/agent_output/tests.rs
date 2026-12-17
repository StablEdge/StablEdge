use super::constants::{
    codes, LEGACY_IMPORT_STATE_DONE, LEGACY_IMPORT_STATE_KEY, MAX_TITLE_CHARS, SOURCE_FOUND,
    SOURCE_GENERATED, SOURCE_IMPORT, SOURCE_MODIFIED, SOURCE_REFERENCE, UNKNOWN_MIME_TYPE,
};
use super::recent::list_page;
use super::repository::{self, NewAgentOutput};
use super::service::mime_for_path;
use super::{
    AgentOutputCursor, AgentOutputRecentQuery, AgentOutputRecordRequest, AgentOutputService,
};
use crate::security::user_config::{AccessScope, UserConfig};
use crate::security::FileSecurityGuard;
use crate::storage::db::user_schema::{open_user_db, runtime_get};
use tempfile::tempdir;

fn guard(user_root: &std::path::Path) -> FileSecurityGuard {
    let conversations = user_root.join("conversations");
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = user_root.join("kb");
    std::fs::create_dir_all(&config.knowledge_base_path).unwrap();
    let mut guard = FileSecurityGuard::new(&config, user_root, &conversations);
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    guard
}

fn request(path: &std::path::Path, key: &str) -> AgentOutputRecordRequest {
    AgentOutputRecordRequest {
        idempotency_key: key.to_string(),
        path: path.to_string_lossy().to_string(),
        thread_id: "thread-1".to_string(),
        turn_id: "turn-1".to_string(),
        stream_id: Some("stream-1".to_string()),
        tool_call_id: Some("tool-1".to_string()),
        title: Some("报告".to_string()),
        description: Some("说明".to_string()),
        source: SOURCE_GENERATED.to_string(),
        primary: true,
    }
}

#[test]
fn record_is_idempotent_and_uses_host_metadata() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let path = conversations
        .join("thread-1")
        .join("out")
        .join("report.csv");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "a,b\n1,2\n").unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());

    let first = service.record(request(&path, "same-key"), &guard).unwrap();
    std::fs::write(&path, "changed").unwrap();
    let second = service.record(request(&path, "same-key"), &guard).unwrap();

    assert_eq!(first.id, second.id);
    assert_eq!(first.file_name, "report.csv");
    assert_eq!(first.mime_type, "text/csv");
    assert_eq!(first.file_size, 8);
    assert_eq!(second.file_size, first.file_size);
}

/// `validate_path` 返回 canonicalize 的结果，Windows 上带 `\\?\` 前缀。这一列会
/// 被前端拿去拼 `file://` URL（`?` 编码成 `%3F` 后页面打不开）和交给
/// `explorer /select,`（静默失败），所以内部表示绝不能落库。
#[test]
fn record_stores_a_path_without_the_verbatim_prefix() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let path = conversations.join("thread-1").join("out").join("page.html");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "<html></html>").unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());

    let row = service.record(request(&path, "verbatim"), &guard).unwrap();

    assert!(
        !row.stored_path.starts_with(r"\\?\"),
        "落库路径仍带 verbatim 前缀: {}",
        row.stored_path
    );
    assert!(row.stored_path.ends_with("page.html"));
}

/// 修复前入库的每一行都带着 `\\?\`。读出口一并归一，老产物无需迁移即可打开。
///
/// 只在 Windows 断言：`\\?\` 在 POSIX 下是合法文件名的一部分，去前缀的口径
/// （`path_norm::strip_unc_prefix`）本就按平台分流，不该在这里被拉平。
#[cfg(windows)]
#[test]
fn reading_an_already_dirty_row_yields_a_clean_path() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let item = NewAgentOutput {
        id: "dirty",
        idempotency_key: "dirty",
        workspace_uuid: None,
        thread_id: "thread",
        turn_id: "",
        stream_id: None,
        tool_call_id: None,
        file_name: "报告.html",
        stored_path: r"\\?\D:\全局测试2\报告.html",
        file_size: 1,
        mime_type: "text/html",
        title: "",
        description: "",
        source: SOURCE_GENERATED,
        primary: true,
        created_at: 100,
    };
    repository::insert_idempotent(&conn, &item).unwrap();

    let rows = repository::list_thread(&conn, "thread").unwrap();

    assert_eq!(rows[0].stored_path, r"D:\全局测试2\报告.html");
}

/// 渠道轮次结束后要按这一轮把交付物发给对面，所以三条过滤都不能少：换一轮的产物、中间文件、
/// 模型只是引用过的既有文件，任何一条漏进来都是往别人的 IM 里发不该发的东西。
#[test]
fn a_turn_only_delivers_what_it_produced_itself() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let insert = |key: &str, stream: Option<&str>, source: &str, primary: bool| {
        repository::insert_idempotent(
            &conn,
            &NewAgentOutput {
                id: key,
                idempotency_key: key,
                workspace_uuid: None,
                thread_id: "thread",
                // 渠道轮次不写 turn_id——这正是 stream_id 成为唯一可靠过滤键的原因。
                turn_id: "",
                stream_id: stream,
                tool_call_id: None,
                file_name: key,
                stored_path: &format!("D:\\out\\{key}"),
                file_size: 1,
                mime_type: "text/plain",
                title: "",
                description: "",
                source,
                primary,
                created_at: 100,
            },
        )
        .unwrap();
    };
    insert("wanted", Some("stream-a"), SOURCE_GENERATED, true);
    insert("other-turn", Some("stream-b"), SOURCE_GENERATED, true);
    insert("intermediate", Some("stream-a"), SOURCE_GENERATED, false);
    insert("only-referenced", Some("stream-a"), SOURCE_REFERENCE, true);

    let rows = repository::list_by_stream(&conn, "thread", "stream-a").unwrap();

    let names: Vec<&str> = rows.iter().map(|row| row.file_name.as_str()).collect();
    assert_eq!(names, vec!["wanted"]);
}

#[test]
fn prune_missing_removes_stale_sql_rows() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let path = conversations
        .join("thread-1")
        .join("out")
        .join("result.txt");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "result").unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());
    service.record(request(&path, "prune-key"), &guard).unwrap();

    std::fs::remove_file(path).unwrap();

    assert_eq!(service.prune_missing().unwrap(), 1);
    assert!(service.list_thread("thread-1", &guard).unwrap().is_empty());
}

#[test]
fn delete_removes_generated_file_but_keeps_user_files() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let out = conversations.join("thread-1").join("out");
    std::fs::create_dir_all(&out).unwrap();
    let generated = out.join("made.txt");
    let referenced = out.join("mine.txt");
    std::fs::write(&generated, "made").unwrap();
    std::fs::write(&referenced, "mine").unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());
    let made = service.record(request(&generated, "made"), &guard).unwrap();
    let mut reference_request = request(&referenced, "mine");
    reference_request.source = SOURCE_REFERENCE.to_string();
    let mine = service.record(reference_request, &guard).unwrap();

    assert!(service.delete(&made.id, &guard).unwrap().file_deleted);
    assert!(!generated.exists());
    assert!(!service.delete(&mine.id, &guard).unwrap().file_deleted);
    assert!(referenced.exists());
    assert!(service.list_thread("thread-1", &guard).unwrap().is_empty());
    assert!(!service.delete(&made.id, &guard).unwrap().file_deleted);
}

#[test]
fn record_rejects_directory_and_unknown_source() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    std::fs::create_dir_all(&conversations).unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations.clone());
    let guard = guard(dir.path());

    assert!(service
        .record(request(&conversations, "directory"), &guard)
        .is_err());
    let file = conversations.join("value.txt");
    std::fs::write(&file, "ok").unwrap();
    let mut invalid = request(&file, "invalid-source");
    invalid.source = "arbitrary".to_string();
    assert!(service.record(invalid, &guard).is_err());
    for (index, source) in [SOURCE_FOUND, SOURCE_MODIFIED, SOURCE_REFERENCE]
        .into_iter()
        .enumerate()
    {
        let mut accepted = request(&file, &format!("accepted-{index}"));
        accepted.source = source.to_string();
        assert!(service.record(accepted, &guard).is_ok());
    }
}

#[test]
fn record_path_errors_distinguish_missing_directory_and_file() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let out_dir = conversations.join("thread-1").join("out");
    std::fs::create_dir_all(&out_dir).unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());

    let missing = service
        .record(request(&out_dir.join("clip.mp4"), "missing"), &guard)
        .unwrap_err();
    assert_eq!(missing.code(), codes::PATH_NOT_FOUND);
    assert!(!missing.retryable());

    let directory = service
        .record(request(&out_dir, "directory"), &guard)
        .unwrap_err();
    assert_eq!(directory.code(), codes::PATH_IS_DIRECTORY);
    assert!(!directory.retryable());

    let video = out_dir.join("clip.mp4");
    std::fs::write(&video, b"\x00\x00\x00\x18ftypmp42").unwrap();
    let row = service.record(request(&video, "file"), &guard).unwrap();
    assert_eq!(row.mime_type, "video/mp4");
}

#[test]
fn mime_for_path_covers_media_and_defaults_unknown() {
    let cases = [
        ("clip.mp4", "video/mp4"),
        ("clip.MOV", "video/quicktime"),
        ("clip.webm", "video/webm"),
        ("clip.mkv", "video/x-matroska"),
        ("song.mp3", "audio/mpeg"),
        ("song.m4a", "audio/mp4"),
        ("song.wav", "audio/wav"),
        ("song.ogg", "audio/ogg"),
        ("song.flac", "audio/flac"),
        ("report.csv", "text/csv"),
        ("notes.md", "text/plain"),
    ];
    for (name, expected) in cases {
        assert_eq!(
            mime_for_path(std::path::Path::new(name)),
            expected,
            "{name}"
        );
    }
    assert_eq!(
        mime_for_path(std::path::Path::new("blob.unknownext")),
        UNKNOWN_MIME_TYPE
    );
    assert_eq!(
        mime_for_path(std::path::Path::new("Makefile")),
        UNKNOWN_MIME_TYPE
    );
}

#[test]
fn manifest_import_is_idempotent_and_preserves_file() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let out = conversations.join("thread-1").join("out");
    std::fs::create_dir_all(&out).unwrap();
    let file = out.join("legacy.txt");
    std::fs::write(&file, "legacy").unwrap();
    let manifest = format!(
        r#"[{{
            "id":"legacy-1",
            "stored_path":"{}",
            "turn_id":"turn-old",
            "created_at":42,
            "source":"",
            "primary":true
        }}]"#,
        file.to_string_lossy().replace('\\', "\\\\")
    );
    let manifest_path = out.join("manifest.json");
    std::fs::write(&manifest_path, manifest).unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());

    // 列表读取必须只查 SQLite，不能被潜在的大型旧 manifest 同步阻塞。
    let before_import = service
        .list_recent(AgentOutputRecentQuery::default())
        .unwrap();
    assert!(before_import.items.is_empty());
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(runtime_get(&conn, LEGACY_IMPORT_STATE_KEY).unwrap(), None);
    drop(conn);

    let first = service.list_thread("thread-1", &guard).unwrap();
    let second = service.list_thread("thread-1", &guard).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(second.len(), 1);
    assert_eq!(first[0].source, SOURCE_IMPORT);
    assert_eq!(first[0].created_at, 42);
    assert!(manifest_path.is_file());

    service.import_all_manifests_once(&guard).unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(
        runtime_get(&conn, LEGACY_IMPORT_STATE_KEY)
            .unwrap()
            .as_deref(),
        Some(LEGACY_IMPORT_STATE_DONE)
    );
}

/// 一条坏的旧记录（这里是落在受保护私有目录里的文件）不能让整轮导入失败：否则
/// 完成标记永远写不上，每次打开产物面板 / 加载更多都会重新扫全部 manifest。
#[test]
fn manifest_import_skips_bad_entries_and_still_marks_done() {
    let dir = tempdir().unwrap();
    let conversations = dir.path().join("conversations");
    let out = conversations.join("thread-1").join("out");
    std::fs::create_dir_all(&out).unwrap();
    let good = out.join("good.txt");
    std::fs::write(&good, "ok").unwrap();
    let bad = out.join("bad.txt");
    std::fs::write(&bad, "bad").unwrap();
    // 坏条目：title 超过上限，record_at 的字段校验会拒绝（线上的同类案例是路径落在
    // 受保护目录被 validate_path 拒绝，走的是同一条错误分支）。
    let too_long_title = "x".repeat(MAX_TITLE_CHARS + 1);
    let manifest = format!(
        r#"[
            {{"id":"bad","stored_path":"{}","turn_id":"t","created_at":1,"title":"{}","source":"","primary":false}},
            {{"id":"good","stored_path":"{}","turn_id":"t","created_at":2,"source":"","primary":true}}
        ]"#,
        bad.to_string_lossy().replace('\\', "\\\\"),
        too_long_title,
        good.to_string_lossy().replace('\\', "\\\\")
    );
    std::fs::write(out.join("manifest.json"), manifest).unwrap();
    // 另一个 thread 的 manifest 是坏 JSON，同样只跳过。
    let broken_out = conversations.join("thread-2").join("out");
    std::fs::create_dir_all(&broken_out).unwrap();
    std::fs::write(broken_out.join("manifest.json"), "not json").unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), conversations);
    let guard = guard(dir.path());

    service.import_all_manifests_once(&guard).unwrap();

    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(
        runtime_get(&conn, LEGACY_IMPORT_STATE_KEY)
            .unwrap()
            .as_deref(),
        Some(LEGACY_IMPORT_STATE_DONE)
    );
    let page = list_page(&conn, &AgentOutputRecentQuery::default()).unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].file_name, "good.txt");
    drop(conn);

    // 导入完成后按 thread 列表不再重新导入：删掉 manifest 也不影响结果。
    std::fs::remove_file(out.join("manifest.json")).unwrap();
    let rows = service.list_thread("thread-1", &guard).unwrap();
    assert_eq!(rows.len(), 1);
}

#[test]
fn cursor_shape_accepts_created_at_and_id() {
    let cursor = AgentOutputCursor {
        created_at: 1,
        id: "id".to_string(),
    };
    assert_eq!(cursor.id, "id");
}
