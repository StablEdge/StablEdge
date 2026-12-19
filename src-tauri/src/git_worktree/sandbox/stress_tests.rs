//! 5a 压测：[`POOL_SIZE`] 个子代理同时取槽、并发改同一仓库，多出的一个排队等到空位。
//! 跑真实 git，耗时打到 stderr：`cargo test sandbox::stress_tests -- --nocapture`。
//! 记录见 `docs/mode/子代理5a压测记录.md`。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tempfile::tempdir;
use tokio::sync::{watch, Barrier};

use super::tests::{git, git_available, init_repo, overlay_dir};
use super::*;
use crate::storage::db::subagent_sandbox::{self as store, STATE_FREE};

/// 模拟子代理干活的时长：让所有槽位同时处于占用状态。
const WORK_HOLD: Duration = Duration::from_millis(300);
const DEPS_MARK: &str = "deps/warm.bin";
const ROUNDS: usize = 2;
/// 所有持有者到齐同步点的上限：有一个在到达前失败时，主流程不再永远等。
const READY_DEADLINE: Duration = Duration::from_secs(300);
/// 整条压测的上限；超时点名并结束测试进程，免得 test:rust 挂几小时没有输出。
const TEST_DEADLINE: Duration = Duration::from_secs(900);
const WATCHDOG_TICK: Duration = Duration::from_secs(1);

/// 看门狗：测试结束（含 panic）时 drop 解除；卡在同步调用里时 tokio 的超时未必触发，所以用独立线程。
struct Watchdog(Arc<AtomicBool>);

impl Watchdog {
    fn arm(name: &'static str) -> Self {
        let done = Arc::new(AtomicBool::new(false));
        let flag = done.clone();
        std::thread::spawn(move || {
            let started = Instant::now();
            while started.elapsed() < TEST_DEADLINE {
                if flag.load(Ordering::Relaxed) {
                    return;
                }
                std::thread::sleep(WATCHDOG_TICK);
            }
            eprintln!("[5a-stress] {name} still running after {TEST_DEADLINE:?}; aborting the test process");
            std::process::abort();
        });
        Self(done)
    }
}

impl Drop for Watchdog {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

struct Run {
    slot: u32,
    fresh: bool,
    deps_kept: bool,
    acquire_ms: u128,
    release_ms: u128,
    branch: String,
}

/// 同一时刻每个槽位只能有一个持有者；冲突即资源竞争。
type Holders = Arc<Mutex<HashSet<u32>>>;

async fn work(
    user_root: PathBuf,
    repo: PathBuf,
    index: usize,
    round: usize,
    holders: Holders,
    ready: Arc<Barrier>,
    mut go: watch::Receiver<bool>,
) -> Run {
    let started = Instant::now();
    let thread = format!("stress-{round}-{index}");
    let outcome = acquire(&user_root, &thread, &repo, None, None, Duration::ZERO)
        .await
        .expect("acquire");
    let AcquireOutcome::Acquired(got) = outcome else {
        panic!("pool of {POOL_SIZE} should not queue the first {POOL_SIZE}");
    };
    let acquire_ms = started.elapsed().as_millis();
    assert!(
        holders.lock().unwrap().insert(got.slot),
        "slot {} handed out twice",
        got.slot
    );
    let dir = overlay_dir(&got.scope_id);
    let deps_kept = dir.join(DEPS_MARK).is_file();
    std::fs::create_dir_all(dir.join("deps")).unwrap();
    std::fs::write(dir.join(DEPS_MARK), "warm").unwrap();
    std::fs::create_dir_all(dir.join("work")).unwrap();
    std::fs::write(dir.join(format!("work/{round}-{index}.txt")), "done\n").unwrap();
    ready.wait().await;
    while !*go.borrow() {
        go.changed().await.unwrap();
    }
    tokio::time::sleep(WORK_HOLD).await;
    holders.lock().unwrap().remove(&got.slot);
    let released_at = Instant::now();
    let released = release(&user_root, &got.scope_id, false, "stress")
        .await
        .expect("release");
    assert_eq!(released.finished.commits, 1);
    Run {
        slot: got.slot,
        fresh: got.fresh,
        deps_kept,
        acquire_ms,
        release_ms: released_at.elapsed().as_millis(),
        branch: released.finished.branch,
    }
}

/// 池满时多出的一个排在第一位；返回排队票。必须在放行持有者之前调用：高负载下一次
/// `acquire` 的 git 检查可能比模拟干活还慢（实测复现过）。
async fn queue_overflow(user_root: &Path, repo: &Path) -> String {
    let probe = acquire(user_root, "stress-q", repo, None, None, Duration::ZERO)
        .await
        .unwrap();
    let AcquireOutcome::Queued(queued) = probe else {
        panic!("full pool should queue: {probe:?}");
    };
    assert_eq!((queued.position, queued.busy), (1, POOL_SIZE as usize));
    queued.ticket
}

/// 带票等待，前面任一槽位归还后拿到空位。
async fn overflow(user_root: &Path, repo: &Path, ticket: String, round: usize) -> (u32, u128) {
    let waited = Instant::now();
    let outcome = acquire(
        user_root,
        "stress-q",
        repo,
        None,
        Some(ticket),
        queue::MAX_WAIT,
    )
    .await
    .unwrap();
    let AcquireOutcome::Acquired(got) = outcome else {
        panic!("queued acquire should succeed once a slot frees (round {round})");
    };
    let wait_ms = waited.elapsed().as_millis();
    release(user_root, &got.scope_id, false, "").await.unwrap();
    (got.slot, wait_ms)
}

async fn round(user_root: &Path, repo: &Path, index: usize) -> (Vec<Run>, u32, u128) {
    let holders: Holders = Arc::default();
    let ready = Arc::new(Barrier::new(POOL_SIZE as usize + 1));
    let (go_tx, go_rx) = watch::channel(false);
    let started = Instant::now();
    let tasks: Vec<_> = (0..POOL_SIZE as usize)
        .map(|i| {
            tokio::spawn(work(
                user_root.to_path_buf(),
                repo.to_path_buf(),
                i,
                index,
                holders.clone(),
                ready.clone(),
                go_rx.clone(),
            ))
        })
        .collect();
    if tokio::time::timeout(READY_DEADLINE, ready.wait())
        .await
        .is_err()
    {
        for task in tasks.into_iter().filter(|task| task.is_finished()) {
            task.await
                .expect("worker failed before reaching the barrier");
        }
        panic!("workers did not all reach the barrier within {READY_DEADLINE:?} (round {index})");
    }
    // 先让多出的一个排上队并开始等，再放行所有持有者。
    let ticket = queue_overflow(user_root, repo).await;
    let waiter = {
        let (user_root, repo) = (user_root.to_path_buf(), repo.to_path_buf());
        tokio::spawn(async move { overflow(&user_root, &repo, ticket, index).await })
    };
    tokio::time::sleep(WORK_HOLD).await;
    go_tx.send(true).unwrap();
    let mut runs = Vec::new();
    for task in tasks {
        runs.push(task.await.expect("worker panicked"));
    }
    let (queued_slot, wait_ms) = waiter.await.expect("waiter panicked");
    eprintln!(
        "[5a-stress] round={index} ok={}/{} total_ms={} queued_wait_ms={wait_ms} queued_slot={queued_slot}",
        runs.len(),
        POOL_SIZE,
        started.elapsed().as_millis()
    );
    for run in &runs {
        eprintln!(
            "[5a-stress]   slot={} fresh={} deps_kept={} acquire_ms={} release_ms={}",
            run.slot, run.fresh, run.deps_kept, run.acquire_ms, run.release_ms
        );
    }
    (runs, queued_slot, wait_ms)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
async fn full_pool_of_operators_share_the_pool_without_conflicts() {
    if !git_available() {
        return;
    }
    let _watchdog = Watchdog::arm("full_pool_of_operators_share_the_pool_without_conflicts");
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let mut first_slots = HashSet::new();
    for index in 0..ROUNDS {
        let (runs, queued_slot, _) = round(user_root.path(), repo.path(), index).await;
        let slots: HashSet<u32> = runs.iter().map(|run| run.slot).collect();
        assert_eq!(
            slots.len(),
            POOL_SIZE as usize,
            "every slot handed out once"
        );
        assert!(slots.contains(&queued_slot));
        if index == 0 {
            assert!(runs.iter().all(|run| run.fresh && !run.deps_kept));
            first_slots = slots;
        } else {
            // 复用同一批槽位，被忽略的依赖目录还在：不用重装。
            assert_eq!(slots, first_slots);
            assert!(runs.iter().all(|run| !run.fresh && run.deps_kept));
        }
        for run in &runs {
            git(repo.path(), &["merge", "--no-edit", "-q", &run.branch]);
        }
    }
    let conn = crate::storage::db::open_user_db(user_root.path()).unwrap();
    let rows = store::list_all(&conn).unwrap();
    assert_eq!(rows.len(), POOL_SIZE as usize);
    assert!(rows.iter().all(|row| row.state == STATE_FREE));
    let merged = std::fs::read_dir(repo.path().join("work")).unwrap().count();
    assert_eq!(merged, POOL_SIZE as usize * ROUNDS);
}
