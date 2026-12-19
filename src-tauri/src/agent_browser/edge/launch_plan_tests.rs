//! 启动兜底的分支选择：拉进程的那一步换成按脚本返回结果的闭包，不起真 Edge。

use super::*;
use std::collections::VecDeque;
use std::future::Ready;
use std::sync::{Arc, Mutex};

#[path = "launch_plan_reap_tests.rs"]
mod reap_leftover;

const PV: &str = "158.0.4370.33";
const OPV: &str = "157.0.4341.60";
/// Chromium 访问冲突崩溃码（`0xC0000005`）：不是「移交」类。
const CRASH_EXIT_CODE: u32 = 0xC000_0005;
const STARTUP_SECS: u64 = 10;

type Calls = Arc<Mutex<Vec<(PathBuf, PathBuf)>>>;
type Scripted = Result<(), LaunchFailure>;

/// 每次调用记下 `(exe, profile)`，按顺序吐出预设结果；成功时返回所用的 exe。
fn scripted(
    results: Vec<Scripted>,
) -> (
    Calls,
    impl FnMut(PathBuf, PathBuf) -> Ready<Result<PathBuf, LaunchFailure>>,
) {
    let calls: Calls = Arc::default();
    let log = calls.clone();
    let mut queue: VecDeque<Scripted> = results.into();
    let attempt = move |exe: PathBuf, profile: PathBuf| {
        log.lock().unwrap().push((exe.clone(), profile));
        let next = queue.pop_front().expect("unexpected extra launch attempt");
        std::future::ready(next.map(|()| exe))
    };
    (calls, attempt)
}

fn pipe_closed(code: u32) -> Scripted {
    Err(LaunchFailure::pipe_closed(
        Some(code),
        pipe_closed_message(Some(code), ""),
    ))
}

struct Fixture {
    _root: tempfile::TempDir,
    exe: PathBuf,
    versioned: PathBuf,
    profile: PathBuf,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let app = root.path().join("Application");
    Fixture {
        exe: app.join("msedge.exe"),
        versioned: app.join(PV).join("msedge.exe"),
        profile: root.path().join("profiles").join("thread-1"),
        _root: root,
    }
}

fn pending(versioned_exe: Option<PathBuf>) -> UpdateEvidence {
    UpdateEvidence {
        pv: Some(PV.to_string()),
        opv: Some(OPV.to_string()),
        new_exe_present: true,
        cmd_has_rename: true,
        versioned_exe,
        ..UpdateEvidence::default()
    }
}

fn internal_message(result: Result<PathBuf, AgentBrowserError>) -> String {
    match result {
        Err(AgentBrowserError::Internal(message)) => message,
        other => panic!("expected an Internal error, got {other:?}"),
    }
}

fn update_pending_tag() -> String {
    format!("[{}] ", codes::EDGE_UPDATE_PENDING)
}

#[tokio::test]
async fn pending_update_skips_the_retry_profile_and_launches_the_versioned_exe() {
    let f = fixture();
    let evidence = pending(Some(f.versioned.clone()));
    let (calls, attempt) = scripted(vec![pipe_closed(0), Ok(())]);
    let used = launch_with_fallback(&f.exe, &f.profile, move |_: &Path| evidence, attempt)
        .await
        .expect("versioned exe launch succeeds");
    assert_eq!(used, f.versioned);
    assert_eq!(
        *calls.lock().unwrap(),
        vec![
            (f.exe.clone(), f.profile.clone()),
            (f.versioned.clone(), f.profile.clone()),
        ],
        "the original profile is kept; no .retry dir"
    );
}

#[tokio::test]
async fn exit_code_21_is_a_handoff_too() {
    let f = fixture();
    let evidence = pending(Some(f.versioned.clone()));
    let (calls, attempt) = scripted(vec![pipe_closed(21), Ok(())]);
    let used = launch_with_fallback(&f.exe, &f.profile, move |_: &Path| evidence, attempt)
        .await
        .unwrap();
    assert_eq!(used, f.versioned);
    assert_eq!(calls.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn without_a_pending_update_a_handoff_retries_on_a_fresh_profile() {
    let f = fixture();
    let (calls, attempt) = scripted(vec![pipe_closed(0), Ok(())]);
    let used = launch_with_fallback(
        &f.exe,
        &f.profile,
        |_: &Path| UpdateEvidence::default(),
        attempt,
    )
    .await
    .unwrap();
    assert_eq!(used, f.exe);
    let calls = calls.lock().unwrap();
    assert_eq!(calls[0], (f.exe.clone(), f.profile.clone()));
    assert_eq!(calls[1], (f.exe.clone(), fallback_profile_dir(&f.profile)));
    assert_ne!(calls[1].1, f.profile);
}

#[tokio::test]
async fn pending_update_without_a_versioned_exe_fails_fast_with_the_dedicated_code() {
    let f = fixture();
    let evidence = pending(None);
    let (calls, attempt) = scripted(vec![pipe_closed(0)]);
    let message = internal_message(
        launch_with_fallback(&f.exe, &f.profile, move |_: &Path| evidence, attempt).await,
    );
    assert!(message.starts_with(&update_pending_tag()), "{message}");
    assert!(message.contains(OPV) && message.contains(PV));
    assert_eq!(
        calls.lock().unwrap().len(),
        1,
        "neither .retry nor a versioned exe"
    );
}

#[tokio::test]
async fn a_failed_versioned_launch_reports_the_update_and_skips_the_retry() {
    let f = fixture();
    let evidence = pending(Some(f.versioned.clone()));
    let (calls, attempt) = scripted(vec![pipe_closed(0), pipe_closed(0)]);
    let message = internal_message(
        launch_with_fallback(&f.exe, &f.profile, move |_: &Path| evidence, attempt).await,
    );
    assert!(message.starts_with(&update_pending_tag()), "{message}");
    assert!(message.contains(&f.versioned.display().to_string()));
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert!(calls.iter().all(|(_, profile)| *profile == f.profile));
}

#[tokio::test]
async fn non_handoff_failures_keep_the_retry_even_when_an_update_is_pending() {
    for failure in [
        pipe_closed(CRASH_EXIT_CODE),
        Err(LaunchFailure::pipe_closed(
            None,
            pipe_closed_message(None, ""),
        )),
        Err(LaunchFailure::Other("Spawn Edge failed".to_string())),
    ] {
        let f = fixture();
        let evidence = pending(Some(f.versioned.clone()));
        let (calls, attempt) = scripted(vec![failure, Ok(())]);
        let used = launch_with_fallback(&f.exe, &f.profile, move |_: &Path| evidence, attempt)
            .await
            .unwrap();
        assert_eq!(used, f.exe);
        assert_eq!(calls.lock().unwrap()[1].1, fallback_profile_dir(&f.profile));
    }
}

#[tokio::test]
async fn timeouts_return_at_once_without_probing_or_retrying() {
    let f = fixture();
    let (calls, attempt) = scripted(vec![Err(LaunchFailure::Timeout(STARTUP_SECS))]);
    let result = launch_with_fallback(
        &f.exe,
        &f.profile,
        |_: &Path| -> UpdateEvidence { panic!("a timeout must not probe the install") },
        attempt,
    )
    .await;
    assert!(matches!(
        result,
        Err(AgentBrowserError::Timeout(STARTUP_SECS))
    ));
    assert_eq!(calls.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_failed_retry_carries_both_reasons_and_a_next_step() {
    let f = fixture();
    let (_calls, attempt) = scripted(vec![
        pipe_closed(0),
        Err(LaunchFailure::Other("boom".to_string())),
    ]);
    let message = internal_message(
        launch_with_fallback(
            &f.exe,
            &f.profile,
            |_: &Path| UpdateEvidence::default(),
            attempt,
        )
        .await,
    );
    assert!(message.contains("退出码 0"), "{message}");
    assert!(message.contains("boom"));
    assert!(message.contains(&f.profile.display().to_string()));
    // 下一步建议写的是退出 Edge，只有 Windows 版带；Linux 版句子见 `launch_failure.rs` 的单测。
    #[cfg(windows)]
    assert!(message.ends_with(codes::LAUNCH_NEXT_STEP));
    assert!(!message.contains(codes::PLACEHOLDER_FIRST));
}

#[test]
fn handoff_means_pipe_closed_with_a_handoff_exit_code() {
    let closed = |code| LaunchFailure::pipe_closed(code, String::new());
    assert!(closed(Some(0)).is_handoff());
    assert!(closed(Some(21)).is_handoff());
    assert!(!closed(Some(1)).is_handoff());
    assert!(!closed(Some(CRASH_EXIT_CODE)).is_handoff());
    assert!(!closed(None).is_handoff());
    assert!(!LaunchFailure::Other(String::new()).is_handoff());
    assert!(!LaunchFailure::Timeout(STARTUP_SECS).is_handoff());
    assert!(is_handoff_exit(Some(0)) && !is_handoff_exit(None));
}

// Linux 上的 `ProcessSnapshot` 只有这一个字段，`..default()` 在那边是多余的；这里保持两边同一份写法。
#[cfg_attr(target_os = "linux", allow(clippy::needless_update))]
#[test]
fn the_snapshot_travels_with_the_failure_for_the_diagnosis_line() {
    assert_eq!(closed_without_snapshot().snapshot(), None);
    let snapshot = ProcessSnapshot {
        job_active_processes: Some(2),
        ..ProcessSnapshot::default()
    };
    let failure = LaunchFailure::PipeClosed {
        exit_code: Some(0),
        message: String::new(),
        snapshot: Some(snapshot.clone()),
        leftover: None,
    };
    assert_eq!(failure.snapshot(), Some(&snapshot));
    assert_eq!(LaunchFailure::Other(String::new()).snapshot(), None);
}

fn closed_without_snapshot() -> LaunchFailure {
    LaunchFailure::pipe_closed(Some(0), String::new())
}

#[tokio::test]
async fn only_a_deleting_dir_keeps_the_retry() {
    let f = fixture();
    let evidence = UpdateEvidence {
        pv: Some(PV.to_string()),
        deleting_dir_present: true,
        versioned_exe: Some(f.versioned.clone()),
        ..UpdateEvidence::default()
    };
    let (calls, attempt) = scripted(vec![pipe_closed(0), Ok(())]);
    let used = launch_with_fallback(&f.exe, &f.profile, move |_: &Path| evidence, attempt)
        .await
        .unwrap();
    assert_eq!(used, f.exe, "the versioned exe is not used");
    assert_eq!(
        calls.lock().unwrap()[1],
        (f.exe.clone(), fallback_profile_dir(&f.profile))
    );
}

// Windows 版报错句（写 Edge）；Linux 版在 `launch_failure.rs` 里测。
#[cfg(windows)]
#[test]
fn pipe_closed_message_explains_the_code_and_appends_stderr() {
    let message = pipe_closed_message(Some(0), "tail line");
    assert!(message.contains("退出码 0"));
    assert!(message.contains(codes::EXPLAIN_NORMAL));
    assert!(message.ends_with("Edge 输出：tail line"));
    let unknown = pipe_closed_message(None, "");
    assert!(unknown.contains(codes::EXIT_CODE_UNKNOWN));
    assert!(!unknown.contains(codes::PLACEHOLDER_WHY));
    assert!(!pipe_closed_message(Some(CRASH_EXIT_CODE), "").contains(codes::WHY_SEPARATOR));
}
