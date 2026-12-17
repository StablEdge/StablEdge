//! 计时探针（`windows_grant_timing_tests.rs`）的夹具：根目录校验、驱动 `ensure`、取消、心跳、预清理与全量核对。

use super::*;
use crate::security::sandbox::windows_acl::DIRECTORY_READ_WRITE;
use crate::security::sandbox::windows_acl_image::read_image;
use crate::security::sandbox::windows_grant_ace::ace_sid;
use crate::security::sandbox::windows_grant_cleanup::{revoke_workspace, GrantCleanup};
use crate::security::sandbox::windows_grant_store::GrantState;
use crate::security::sandbox::windows_identity::comparable;
use std::future::Future;
use std::path::Path;

const ROOT_ENV: &str = "STABLEDGE_GRANT_PROBE_ROOT";
const HEARTBEAT: Duration = Duration::from_millis(100);
/// 取消阶段：处理到首次铺授权对象数的 `CANCEL_AT_NUMERATOR / CANCEL_AT_DENOMINATOR` 时取消。
pub(super) const CANCEL_AT_NUMERATOR: u64 = 1;
pub(super) const CANCEL_AT_DENOMINATOR: u64 = 2;
/// 取消阶段那次 `ensure` 的等待上限：远长于整次铺授权，只等取消把它放回来。
const CANCEL_PHASE_WAIT: Duration = Duration::from_secs(3600);
/// 等任务停下、从任务表摘除的上限。
const STOP_TIMEOUT: Duration = Duration::from_secs(60);
/// 精确记录任务停下时刻的轮询间隔。
const STOP_SPIN: Duration = Duration::from_millis(1);
/// 核对失败时打印的残留样本条数。
const LEFTOVER_SAMPLES: usize = 8;
pub(super) const DONE: GrantCleanup = GrantCleanup {
    revoked: 1,
    failed: 0,
};

pub(super) struct Probe {
    pub identity: WorkspaceIdentity,
    pub sid: String,
    pub context: DetachContext,
}

impl Probe {
    fn spec(&self) -> GrantSpec {
        GrantSpec {
            identity: self.identity.clone(),
            sid: self.sid.clone(),
            mask: DIRECTORY_READ_WRITE,
            masked: Vec::new(),
            locked: Vec::new(),
            context: self.context.clone(),
        }
    }

    pub(super) fn state(&self) -> Option<GrantState> {
        GrantStore::new(self.context.grants_dir().to_path_buf())
            .load(&self.identity.digest)
            .map(|record| record.state)
    }
}

/// 中途 panic 时停下任务并按登记撤干净（`revoke_workspace` 先 `cancel_and_wait`）；正常走完时登记已删。
pub(super) struct Guard<'a>(pub &'a Probe);

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        revoke_workspace(&self.0.context, &self.0.identity.path);
    }
}

/// 根目录必须存在且在 `%TEMP%` 下（规范化后比较，解开 8.3 短名与联接），否则 panic。
pub(super) fn probe_root() -> PathBuf {
    let raw = std::env::var_os(ROOT_ENV).unwrap_or_else(|| {
        panic!("未设置 {ROOT_ENV}：先用造树脚本在 %TEMP% 下造测试树，再把路径设到这个变量（本用例不 skip）")
    });
    let root = std::fs::canonicalize(&raw).unwrap_or_else(|error| {
        panic!(
            "{ROOT_ENV} 打不开（{error}）：{}",
            Path::new(&raw).display()
        )
    });
    let temp = std::fs::canonicalize(std::env::temp_dir()).expect("%TEMP% 应可规范化");
    let prefix = format!("{}\\", comparable(&temp));
    assert!(
        root.is_dir() && comparable(&root).starts_with(&prefix),
        "{ROOT_ENV} 必须是 %TEMP%（{}）下的目录，防止误铺到真目录：{}",
        temp.display(),
        root.display()
    );
    root
}

#[derive(Debug, Default)]
pub(super) struct Calls {
    count: u32,
    longest: Duration,
}

/// 照 Sidecar 的做法反复调用 `ensure` 直到铺完；中间只接受与阶段相符的「准备中」码。
pub(super) async fn drive(probe: &Probe, resumed: bool) -> Calls {
    let mut calls = Calls::default();
    loop {
        let started = Instant::now();
        let result = ensure(probe.spec(), PREPARE_WAIT).await;
        calls.count += 1;
        calls.longest = calls.longest.max(started.elapsed());
        match result {
            Ok(()) => return calls,
            Err(SandboxError::Preparing { .. }) if !resumed => {}
            Err(SandboxError::PrepareResuming { .. }) if resumed => {}
            Err(other) => panic!("铺授权出错（续铺阶段：{resumed}）：{other}"),
        }
    }
}

pub(super) struct CancelReport {
    /// 发出取消时任务已处理的对象数。
    pub at: u64,
    /// 从发出取消到任务写下结果（真正停下），以 `STOP_SPIN` 精度轮询。
    pub stopped: Duration,
    /// 从发出取消到 `cancel_and_wait` 返回（它按 `POLL_INTERVAL` 轮询）。
    pub returned: Duration,
}

/// 起一次铺授权，处理到 `target` 个对象时用生产的 `cancel_and_wait` 取消。
pub(super) async fn cancel_midway(probe: &Probe, target: u64) -> CancelReport {
    let digest = probe.identity.digest.clone();
    let pending = tokio::spawn(ensure(probe.spec(), CANCEL_PHASE_WAIT));
    let job = loop {
        if let Some(job) = running(&digest) {
            break job;
        }
        assert!(!pending.is_finished(), "取消阶段的铺授权任务没有起来");
        tokio::time::sleep(HEARTBEAT).await;
    };
    while job.processed.load(Ordering::Relaxed) < target {
        assert!(
            job.outcome().is_none(),
            "还没到 {target} 个对象任务就结束了"
        );
        tokio::time::sleep(HEARTBEAT).await;
    }
    let at = job.processed.load(Ordering::Relaxed);
    let started = Instant::now();
    let watched = job.clone();
    let watcher = tokio::task::spawn_blocking(move || {
        while watched.outcome().is_none() && started.elapsed() < STOP_TIMEOUT {
            std::thread::sleep(STOP_SPIN);
        }
        started.elapsed()
    });
    let cancelled = tokio::task::spawn_blocking(move || cancel_and_wait(&digest, STOP_TIMEOUT))
        .await
        .expect("cancel_and_wait 线程");
    let returned = started.elapsed();
    assert!(cancelled, "{STOP_TIMEOUT:?} 内任务没有停下");
    let stopped = watcher.await.expect("停下计时线程");
    assert_eq!(job.outcome(), Some(Outcome::Cancelled));
    let result = pending.await.expect("取消阶段的 ensure 任务");
    assert!(
        matches!(result, Err(SandboxError::Preparing { .. })),
        "取消后 ensure 应报准备中：{result:?}"
    );
    CancelReport {
        at,
        stopped,
        returned,
    }
}

/// 任务写下结果后才从任务表摘除；续铺前等它摘掉，免得续铺的第一次调用接上已取消的旧任务。
pub(super) async fn wait_until_detached(digest: &str) {
    let deadline = Instant::now() + STOP_TIMEOUT;
    while running(digest).is_some() {
        assert!(Instant::now() < deadline, "已取消的任务迟迟没有摘除");
        tokio::time::sleep(HEARTBEAT).await;
    }
}

pub(super) struct Measured<T> {
    pub value: T,
    pub elapsed: Duration,
    pub runtime_gap: Duration,
    pub thread_gap: Duration,
    /// 心跳抓到的铺授权任务（拿着 `Arc`，任务摘除后也能读最终对象数）。
    job: Option<Arc<Job>>,
}

impl<T> Measured<T> {
    pub(super) fn processed(&self) -> Option<u64> {
        self.job
            .as_ref()
            .map(|job| job.processed.load(Ordering::Relaxed))
    }
}

/// 跑 `work`，期间两路心跳：调用方运行时上的任务（顺手抓住正在跑的任务）与一个系统线程。
pub(super) async fn measured<T>(digest: &str, work: impl Future<Output = T>) -> Measured<T> {
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = stop.clone();
    let thread = std::thread::spawn(move || {
        let (mut last, mut gap) = (Instant::now(), Duration::ZERO);
        while !thread_stop.load(Ordering::Relaxed) {
            std::thread::sleep(HEARTBEAT);
            gap = gap.max(last.elapsed());
            last = Instant::now();
        }
        gap
    });
    let (beat_stop, beat_digest) = (stop.clone(), digest.to_owned());
    let beat = tokio::spawn(async move {
        let (mut last, mut gap, mut job) = (Instant::now(), Duration::ZERO, None);
        while !beat_stop.load(Ordering::Relaxed) {
            tokio::time::sleep(HEARTBEAT).await;
            gap = gap.max(last.elapsed());
            last = Instant::now();
            if job.is_none() {
                job = running(&beat_digest);
            }
        }
        (gap, job)
    });
    let started = Instant::now();
    let value = work.await;
    let elapsed = started.elapsed();
    stop.store(true, Ordering::Relaxed);
    let (runtime_gap, job) = beat.await.expect("运行时心跳任务");
    let thread_gap = thread.join().expect("系统线程心跳");
    Measured {
        value,
        elapsed,
        runtime_gap,
        thread_gap,
        job,
    }
}

pub(super) fn per_second(objects: u64, elapsed: Duration) -> f64 {
    objects as f64 / elapsed.as_secs_f64().max(f64::EPSILON)
}

pub(super) fn print_grant(label: &str, objects: u64, m: &Measured<Calls>) {
    println!(
        "[probe] {label}：{objects} 个对象，耗时 {:.1}s，{:.0} 个/秒；ensure 调用 {} 次，单次最长 {:.1}s（上限 {}s）；心跳最大间隔：调用方运行时 {}ms，系统线程 {}ms",
        m.elapsed.as_secs_f64(),
        per_second(objects, m.elapsed),
        m.value.count,
        m.value.longest.as_secs_f64(),
        PREPARE_WAIT.as_secs(),
        m.runtime_gap.as_millis(),
        m.thread_gap.as_millis(),
    );
}

/// 撤掉上次探针中途被杀留下的本 SID ACE，保证第一阶段是真首次铺；返回（遍历数，改动数）。
pub(super) fn revoke_leftovers(root: &Path, sid: &[u8]) -> (u64, u64) {
    let (processed, never) = (AtomicU64::new(0), || false);
    let report = walk(&Walk {
        root,
        mode: WalkMode::Revoke,
        sids: &[sid.to_vec()],
        exclude: &[],
        locked: &[],
        processed: &processed,
        should_stop: &never,
    });
    (report.processed, report.changed)
}

#[derive(Debug, Default)]
pub(super) struct Scan {
    pub objects: u64,
    pub unreadable: u64,
    pub leftovers: u64,
    pub samples: Vec<PathBuf>,
}

/// 全量核对：遍历整棵树（不跟联接 / 符号链接），逐个读 DACL 找本 SID 的 ACE。
pub(super) fn scan(root: &Path, sid: &[u8]) -> Scan {
    let mut scan = Scan::default();
    let mut stack = vec![(root.to_path_buf(), true)];
    while let Some((path, is_dir)) = stack.pop() {
        scan.objects += 1;
        match read_image(&path) {
            Ok(image) if image.aces.iter().any(|ace| ace_sid(ace) == Some(sid)) => {
                scan.leftovers += 1;
                if scan.samples.len() < LEFTOVER_SAMPLES {
                    scan.samples.push(path.clone());
                }
            }
            Ok(_) => {}
            Err(_) => scan.unreadable += 1,
        }
        if !is_dir {
            continue;
        }
        for entry in std::fs::read_dir(&path).into_iter().flatten().flatten() {
            match entry.file_type() {
                Ok(kind) if !kind.is_symlink() => stack.push((entry.path(), kind.is_dir())),
                _ => {}
            }
        }
    }
    scan
}
