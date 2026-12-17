//! 首次启动留下的残留进程：走新版本 exe 前先结束并等它退完，走 `.retry` 时直接放掉。
//! 从 `launch_plan_tests.rs` 拆出，`fixture`、`pending`、`scripted` 等辅助函数沿用那边的。

use super::*;
use std::time::{Duration, Instant};

/// 单测里等残留进程的上限：远小于生产的 [`REAP_TIMEOUT`]，不拖慢测试。
const TEST_REAP_BUDGET: Duration = Duration::from_millis(100);
/// 事件日志里的三种事件。
const ATTEMPT: &str = "attempt";
const TERMINATED: &str = "terminated";
const DROPPED: &str = "dropped";

type Events = Arc<Mutex<Vec<&'static str>>>;

/// 假的残留进程：把「被结束」「被放掉」记进共享事件日志。
#[derive(Debug)]
struct FakeLeftover {
    events: Events,
    /// 为 false 时结束后也一直不退。
    exits_when_terminated: bool,
}

impl Leftover for FakeLeftover {
    fn terminate(&self) {
        self.events.lock().unwrap().push(TERMINATED);
    }

    fn is_drained(&self) -> bool {
        self.exits_when_terminated && self.events.lock().unwrap().contains(&TERMINATED)
    }
}

impl Drop for FakeLeftover {
    fn drop(&mut self) {
        if let Ok(mut events) = self.events.lock() {
            events.push(DROPPED);
        }
    }
}

/// 移交类失败，并留下一个假的残留进程。
fn handoff_with_leftover(events: &Events, exits_when_terminated: bool) -> Scripted {
    let mut failure = LaunchFailure::pipe_closed(Some(0), pipe_closed_message(Some(0), ""));
    if let LaunchFailure::PipeClosed { leftover, .. } = &mut failure {
        *leftover = Some(Box::new(FakeLeftover {
            events: events.clone(),
            exits_when_terminated,
        }));
    }
    Err(failure)
}

/// 同 [`scripted`]，另把每次启动记成 [`ATTEMPT`] 事件。
fn logged(
    events: &Events,
    results: Vec<Scripted>,
) -> (
    Calls,
    impl FnMut(PathBuf, PathBuf) -> Ready<Result<PathBuf, LaunchFailure>>,
) {
    let (calls, mut inner) = scripted(results);
    let events = events.clone();
    let attempt = move |exe: PathBuf, profile: PathBuf| {
        events.lock().unwrap().push(ATTEMPT);
        inner(exe, profile)
    };
    (calls, attempt)
}

#[tokio::test]
async fn the_first_launch_is_reaped_before_the_versioned_exe_starts() {
    let f = fixture();
    let events = Events::default();
    let evidence = pending(Some(f.versioned.clone()));
    let (calls, attempt) = logged(&events, vec![handoff_with_leftover(&events, true), Ok(())]);
    let used = launch_with_fallback_within(
        &f.exe,
        &f.profile,
        move |_: &Path| evidence,
        attempt,
        TEST_REAP_BUDGET,
    )
    .await
    .unwrap();
    assert_eq!(used, f.versioned);
    assert_eq!(
        *events.lock().unwrap(),
        vec![ATTEMPT, TERMINATED, DROPPED, ATTEMPT],
        "the first job is terminated and released before the versioned exe starts"
    );
    assert_eq!(
        calls.lock().unwrap()[1],
        (f.versioned.clone(), f.profile.clone())
    );
}

#[tokio::test]
async fn the_retry_path_drops_the_leftover_without_waiting() {
    let f = fixture();
    let events = Events::default();
    let (calls, attempt) = logged(&events, vec![handoff_with_leftover(&events, false), Ok(())]);
    let started = Instant::now();
    let used = launch_with_fallback(
        &f.exe,
        &f.profile,
        |_: &Path| UpdateEvidence::default(),
        attempt,
    )
    .await
    .unwrap();
    assert_eq!(used, f.exe);
    assert_eq!(*events.lock().unwrap(), vec![ATTEMPT, DROPPED, ATTEMPT]);
    assert!(
        started.elapsed() < REAP_TIMEOUT,
        "a fresh profile does not wait for the leftover"
    );
    assert_eq!(calls.lock().unwrap()[1].1, fallback_profile_dir(&f.profile));
}

#[tokio::test]
async fn reap_gives_up_after_the_budget() {
    let f = fixture();
    let events = Events::default();
    let evidence = pending(Some(f.versioned.clone()));
    let (_calls, attempt) = logged(&events, vec![handoff_with_leftover(&events, false), Ok(())]);
    let started = Instant::now();
    let used = launch_with_fallback_within(
        &f.exe,
        &f.profile,
        move |_: &Path| evidence,
        attempt,
        TEST_REAP_BUDGET,
    )
    .await
    .expect("a leftover that never exits must not block the launch");
    let elapsed = started.elapsed();
    assert_eq!(used, f.versioned);
    assert!(elapsed >= TEST_REAP_BUDGET, "waited {elapsed:?}");
    assert!(
        elapsed < REAP_TIMEOUT,
        "the given budget is used, waited {elapsed:?}"
    );
    assert_eq!(
        *events.lock().unwrap(),
        vec![ATTEMPT, TERMINATED, DROPPED, ATTEMPT]
    );

    let stuck = FakeLeftover {
        events: Events::default(),
        exits_when_terminated: false,
    };
    assert!(!reap(Some(Box::new(stuck)), TEST_REAP_BUDGET).await);
}
