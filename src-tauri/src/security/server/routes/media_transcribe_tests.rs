//! 转写路由：源文件 / 输出路径的越权拒绝、错误体形状、总时限与请求断开时的取消。

use super::*;
use crate::security::user_config::{AccessScope, UserConfig};
use axum::body::to_bytes;
use axum::http::StatusCode;
use tempfile::tempdir;

const THREAD: &str = "t-1";
const BODY_LIMIT: usize = 64 * 1024;
const WAIT: Duration = Duration::from_secs(5);

fn restricted_guard(user_root: &Path, kb: &Path) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = kb.to_path_buf();
    config.workspace_paths = Vec::new();
    let mut guard = FileSecurityGuard::new(&config, user_root, &user_root.join("conversations"));
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    guard
}

struct Workspace {
    _root: tempfile::TempDir,
    _outside: tempfile::TempDir,
    kb: PathBuf,
    outside: PathBuf,
    guard: FileSecurityGuard,
}

fn workspace() -> Workspace {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let kb = root.path().join("kb");
    std::fs::create_dir_all(kb.join("folder")).unwrap();
    std::fs::write(kb.join("meeting.mp4"), b"media").unwrap();
    std::fs::write(outside.path().join("secret.mp3"), b"media").unwrap();
    let guard = restricted_guard(root.path(), &kb);
    Workspace {
        kb,
        outside: outside.path().to_path_buf(),
        guard,
        _root: root,
        _outside: outside,
    }
}

fn job_code(failure: Failure) -> &'static str {
    match failure {
        Failure::Job(error) => error.code,
        Failure::Security(error) => panic!("expected job error, got security error {error:?}"),
    }
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn source_inside_workspace_is_accepted() {
    let ws = workspace();
    let resolved = validate_source(&ws.guard, &text(&ws.kb.join("meeting.mp4")), THREAD).unwrap();
    assert!(resolved.ends_with("meeting.mp4"));
}

#[test]
fn source_outside_workspace_or_traversing_out_is_rejected_as_security() {
    let ws = workspace();
    let outside = validate_source(&ws.guard, &text(&ws.outside.join("secret.mp3")), THREAD);
    assert!(matches!(
        outside,
        Err(Failure::Security(SecurityError::PathTraversal(_)))
    ));
    let traversal = format!("{}/../../secret.mp3", ws.kb.display());
    let traversal = validate_source(&ws.guard, &traversal, THREAD);
    assert!(matches!(traversal, Err(Failure::Security(_))));
}

#[test]
fn missing_files_and_folders_have_their_own_codes() {
    let ws = workspace();
    let missing = validate_source(&ws.guard, &text(&ws.kb.join("none.wav")), THREAD);
    assert_eq!(
        job_code(missing.unwrap_err()),
        codes::MEDIA_TRANSCRIBE_FILE_NOT_FOUND
    );
    let folder = validate_source(&ws.guard, &text(&ws.kb.join("folder")), THREAD);
    assert_eq!(
        job_code(folder.unwrap_err()),
        codes::MEDIA_TRANSCRIBE_NOT_A_FILE
    );
}

#[test]
fn save_to_is_checked_for_writing_before_any_work() {
    let ws = workspace();
    let source = ws.kb.join("meeting.mp4");
    let ok = validate_save_to(&ws.guard, &text(&ws.kb.join("out.md")), THREAD, &source).unwrap();
    assert!(ok.ends_with("out.md"));
    let outside = validate_save_to(
        &ws.guard,
        &text(&ws.outside.join("out.md")),
        THREAD,
        &source,
    );
    assert!(matches!(outside, Err(Failure::Security(_))));
    let itself = validate_save_to(&ws.guard, &text(&source), THREAD, &source);
    assert_eq!(
        job_code(itself.unwrap_err()),
        codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT
    );
    let folder = validate_save_to(&ws.guard, &text(&ws.kb.join("folder")), THREAD, &source);
    assert_eq!(
        job_code(folder.unwrap_err()),
        codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT
    );
}

/// 导出落点：项目对话在项目根的 `transcripts/`，全局对话在全局项目目录的 `transcripts/`；
/// SSH 对话、绑定未知、写入裁决不放行时退回 `<conversations_dir>/<thread>/out/`。
#[test]
fn export_dir_prefers_the_workspace_and_falls_back_to_the_conversation() {
    use crate::media_transcribe::constants::{CONVERSATION_OUT_DIR, TRANSCRIPTS_DIR};
    use crate::media_transcribe::export::export_dir;
    use crate::security::thread_scope::ThreadScope;
    let ws = workspace();
    let conversations = ws.kb.parent().unwrap().join("conversations");
    std::fs::create_dir_all(ws.kb.parent().unwrap().join("projects")).unwrap();
    let fallback = conversations.join(THREAD).join(CONVERSATION_OUT_DIR);
    let dir_for = |scope: ThreadScope| export_dir(&ws.guard, &scope, THREAD, &conversations);
    let project = dir_for(ThreadScope::Local {
        root: ws.kb.clone(),
    })
    .unwrap();
    assert!(project.ends_with(Path::new("kb").join(TRANSCRIPTS_DIR)));
    assert!(!project.to_string_lossy().starts_with(r"\\?\"));
    let global = dir_for(ThreadScope::Global).unwrap();
    assert!(global.ends_with(Path::new("projects").join(TRANSCRIPTS_DIR)));
    let denied = dir_for(ThreadScope::Local {
        root: ws.outside.clone(),
    });
    assert_eq!(denied.as_deref(), Some(fallback.as_path()));
    let remote = dir_for(ThreadScope::Remote {
        profile_id: "p".into(),
        root: "/srv/app".into(),
    });
    assert_eq!(remote.as_deref(), Some(fallback.as_path()));
    assert_eq!(
        dir_for(ThreadScope::Unknown).as_deref(),
        Some(fallback.as_path())
    );
    let unsafe_thread = export_dir(&ws.guard, &ThreadScope::Unknown, "../x", &conversations);
    assert_eq!(unsafe_thread, None);
}

#[test]
fn export_dir_falls_back_when_projects_home_is_not_configured() {
    use crate::media_transcribe::export::export_dir;
    use crate::security::thread_scope::ThreadScope;
    let mut ws = workspace();
    let root = ws.kb.parent().unwrap().to_path_buf();
    ws.guard
        .set_workspace_runtime(root.join("projects"), None, false);
    let conversations = root.join("conversations");
    let dir = export_dir(&ws.guard, &ThreadScope::Global, THREAD, &conversations).unwrap();
    assert!(dir.starts_with(&conversations));
}

#[tokio::test]
async fn job_failures_use_the_module_error_body() {
    let response =
        Failure::Job(JobError::new(codes::MEDIA_TRANSCRIBE_NO_AUDIO, "没有音轨")).into_response();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = to_bytes(response.into_body(), BODY_LIMIT).await.unwrap();
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["success"], false);
    assert_eq!(body["error"]["code"], codes::MEDIA_TRANSCRIBE_NO_AUDIO);
    assert_eq!(body["error"]["retryable"], false);
    let denied = Failure::Security(SecurityError::PathTraversal("x".into())).into_response();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}

fn outcome() -> JobOutcome {
    JobOutcome {
        transcript: Default::default(),
        duration_secs: 1.0,
        segment_count: 1,
        trim: None,
        warnings: Vec::new(),
    }
}

#[tokio::test]
async fn supervise_returns_the_job_result() {
    let result = supervise(async { Ok(outcome()) }, AsrCancel::default(), WAIT).await;
    assert_eq!(result.unwrap(), outcome());
}

#[tokio::test]
async fn supervise_times_out_and_cancels_the_job() {
    let cancel = AsrCancel::default();
    let job = std::future::pending::<Result<JobOutcome, JobError>>();
    let error = supervise(job, cancel.clone(), Duration::from_millis(20))
        .await
        .unwrap_err();
    assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_TIMEOUT);
    assert!(error.retryable);
    assert!(cancel.is_cancelled());
}

#[tokio::test]
async fn dropped_request_cancels_the_background_job() {
    let cancel = AsrCancel::default();
    let observed = cancel.clone();
    let (stopped_tx, stopped_rx) = tokio::sync::oneshot::channel();
    let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
    let job = async move {
        let _ = started_tx.send(());
        observed.cancelled().await;
        let _ = stopped_tx.send(());
        Err(JobError::cancelled())
    };
    let request = tokio::spawn(supervise(job, cancel.clone(), WAIT));
    tokio::time::timeout(WAIT, started_rx)
        .await
        .unwrap()
        .unwrap();
    request.abort();
    tokio::time::timeout(WAIT, stopped_rx)
        .await
        .unwrap()
        .unwrap();
    assert!(cancel.is_cancelled());
}
