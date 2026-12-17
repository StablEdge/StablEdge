use super::state::ABANDON_GRACE;
use super::*;

fn long_ago() -> Instant {
    Instant::now()
        .checked_sub(ABANDON_GRACE * 2)
        .expect("系统开机时间应长于两倍宽限期")
}

#[test]
fn job_stops_when_cancelled_or_abandoned_but_not_while_awaited() {
    let job = Arc::new(Job::new(false));
    assert!(!job.should_stop());
    let waiter = Waiter::new(job.clone());
    *job.last_touch.lock().unwrap() = long_ago();
    assert!(!job.should_stop(), "有等待者时不算放弃");
    drop(waiter);
    assert!(!job.should_stop(), "等待者刚离开，宽限期内不停");
    *job.last_touch.lock().unwrap() = long_ago();
    assert!(job.should_stop(), "没有等待者且超过宽限期");
    let fresh = Job::new(false);
    fresh.cancel.store(true, Ordering::Relaxed);
    assert!(fresh.should_stop());
}

#[test]
fn preparing_carries_progress() {
    let job = Job::new(false);
    job.processed.store(1234, Ordering::Relaxed);
    match preparing(&job) {
        SandboxError::Preparing { processed } => assert_eq!(processed, 1234),
        other => panic!("unexpected {other}"),
    }
}

#[test]
fn interrupted_job_reports_resuming_instead_of_preparing() {
    let job = Job::new(true);
    job.processed.store(56, Ordering::Relaxed);
    match preparing(&job) {
        SandboxError::PrepareResuming { processed } => assert_eq!(processed, 56),
        other => panic!("unexpected {other}"),
    }
}

/// 移除工作区 / 卸载清理碰到正在铺的任务：先取消、等它停下（登记仍是 Pending），再整树撤。
#[test]
fn cancel_and_wait_stops_a_running_job() {
    const DIGEST: &str = "cancel-and-wait-test";
    let job = Arc::new(Job::new(false));
    jobs()
        .get_or_insert_with(HashMap::new)
        .insert(DIGEST.to_owned(), job.clone());
    let worker = job.clone();
    let handle = std::thread::spawn(move || {
        while !worker.should_stop() {
            std::thread::sleep(POLL_INTERVAL);
        }
        *worker.outcome.lock().unwrap() = Some(Outcome::Cancelled);
        forget(DIGEST, &worker);
    });
    assert!(cancel_and_wait(DIGEST, ABANDON_GRACE));
    handle.join().unwrap();
    assert_eq!(job.outcome(), Some(Outcome::Cancelled));
    assert!(running(DIGEST).is_none());
}

#[test]
fn cancel_without_job_returns_immediately() {
    assert!(cancel_and_wait("no-such-digest", Duration::ZERO));
}
