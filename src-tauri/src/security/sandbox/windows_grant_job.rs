//! 首次铺持久授权的后台任务（仅 Windows）。
//!
//! 工作区可能是整个用户目录（首次约几分钟，视主目录文件数而定，实测见 NOTES.md），不能卡在某一次运行里：
//!
//! - 每个工作区至多一个任务，跑在自己的 `std::thread` 上，不占 tokio worker；全局表只在登记 /
//!   摘除任务时短暂持锁，遍历期间不持任何全局锁（每个对象的 ACL 锁只在改写那一下持有）。
//! - 运行最多等 [`PREPARE_WAIT`]；没铺完就返回 `SandboxError::Preparing`（带已处理对象数），
//!   Sidecar 显示进度并重试同一调用，重试时接上同一个任务，不会重铺。登记是 `Pending`（上次中断）时改报
//!   `PrepareResuming`，让用户和模型知道是在接着铺、不是卡住。
//! - 只在真要在这个工作区跑脚本时才铺 / 续铺（`ensure` 只由运行路径调用）：启动、清孤儿不铺。
//! - 取消复用现有停止链路：用户停止当前工具调用后 Sidecar 不再重试，任务没有等待者超过
//!   [`ABANDON_GRACE`] 就自行停下；移除工作区时直接 [`cancel_and_wait`]。
//! - 取消后选「续铺」而不是回滚：登记先以 `Pending` 落盘再写第一个 ACE，停下时保持 `Pending`；
//!   已铺的 ACE 只给这个固定 SID，没有进程以它运行时不可用，下次运行接着铺（已铺对象只读不写），
//!   卸载 / 移除工作区按登记整树撤。回滚要再走一遍同样多的对象，取消反而更慢，还要再铺一次。
//! - 遍历期间持住工作区里被遮挡的 P（断开继承、加一次引用），遍历遇到受保护目录即停，P 的子树
//!   不会被铺上授权；铺完释放，P 走快路径恢复（父目录指纹不含 AppContainer ACE，不变）。

use super::windows_acl_deny::with_root_lock;
use super::windows_acl_detach::{detach, release, DetachContext};
use super::windows_acl_edit::sid_bytes;
use super::windows_grant_cleanup::revoke_relocated;
use super::windows_grant_store::{GrantRecord, GrantStore};
use super::windows_grant_walk::{run as walk, Walk, WalkMode};
use super::windows_identity::{file_identity, FileIdentity, WorkspaceIdentity};
use super::SandboxError;
use crate::security::skill_script::generated_contract::SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS;
use state::{forget, jobs, preparing, running, Job, Outcome, Waiter, POLL_INTERVAL};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
// 计时探针（`timing_support`）经 `use super::*` 用到这两个原子类型。
#[cfg(test)]
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, PoisonError};
use std::time::{Duration, Instant};

/// 任务表、等待者、取消 / 放弃判定与进度。
#[path = "windows_grant_job_state.rs"]
mod state;

/// 一次运行最多等首次铺授权这么久，之后返回 `Preparing` 让 Sidecar 重试（协议常量）。
pub(super) const PREPARE_WAIT: Duration =
    Duration::from_secs(SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS as u64);

pub(super) struct GrantSpec {
    pub identity: WorkspaceIdentity,
    pub sid: String,
    pub mask: u32,
    /// 工作区里要遮挡的 P（规范化路径），遍历期间保持断开。
    pub masked: Vec<PathBuf>,
    /// 改写前要持 ACL 锁的对象（比较键，别的运行会在这些路径上授权）。
    pub locked: Vec<String>,
    pub context: DetachContext,
}

/// 确保工作区的持久授权已铺好：登记已完成直接返回；否则接上或启动后台任务，最多等 `wait`。
pub(super) async fn ensure(spec: GrantSpec, wait: Duration) -> Result<(), SandboxError> {
    let attached = tokio::task::spawn_blocking(move || attach(spec))
        .await
        .map_err(|_| SandboxError::Setup)??;
    let Some(job) = attached else {
        return Ok(());
    };
    let waiter = Waiter::new(job);
    let deadline = Instant::now() + wait;
    loop {
        match waiter.0.outcome() {
            Some(Outcome::Done) => return Ok(()),
            Some(Outcome::Failed) => return Err(SandboxError::Setup),
            Some(Outcome::Cancelled) => return Err(preparing(&waiter.0)),
            None if Instant::now() >= deadline => return Err(preparing(&waiter.0)),
            None => tokio::time::sleep(POLL_INTERVAL).await,
        }
    }
}

/// 阻塞线程里：已完成返回 `None`；否则返回正在跑（或刚启动）的任务。
fn attach(spec: GrantSpec) -> Result<Option<Arc<Job>>, SandboxError> {
    let digest = spec.identity.digest.clone();
    if let Some(job) = running(&digest) {
        return Ok(Some(job));
    }
    let identity = file_identity(&spec.identity.path).ok();
    let store = GrantStore::new(spec.context.grants_dir().to_path_buf());
    let previous = store.load(&digest);
    if previous
        .as_ref()
        .is_some_and(|record| record.satisfies(&spec.sid, spec.mask, identity))
    {
        return Ok(None);
    }
    let resumed = previous.is_some_and(|record| record.interrupted(&spec.sid, identity));
    let job = {
        let mut guard = jobs();
        let table = guard.get_or_insert_with(HashMap::new);
        if let Some(job) = table.get(&digest) {
            return Ok(Some(job.clone()));
        }
        let job = Arc::new(Job::new(resumed));
        table.insert(digest.clone(), job.clone());
        job
    };
    let worker = job.clone();
    let spawned = std::thread::Builder::new()
        .name("sandbox-grant".into())
        .spawn(move || run_job(spec, identity, worker));
    if spawned.is_err() {
        forget(&digest, &job);
        return Err(SandboxError::Setup);
    }
    Ok(Some(job))
}

fn run_job(spec: GrantSpec, identity: Option<FileIdentity>, job: Arc<Job>) {
    let started = Instant::now();
    let outcome = prepare(&spec, identity, &job);
    tracing::info!(
        outcome = ?outcome,
        processed = job.processed.load(Ordering::Relaxed),
        elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        "sandbox persistent grant job finished"
    );
    *job.outcome.lock().unwrap_or_else(PoisonError::into_inner) = Some(outcome);
    forget(&spec.identity.digest, &job);
}

fn prepare(spec: &GrantSpec, identity: Option<FileIdentity>, job: &Job) -> Outcome {
    let store = GrantStore::new(spec.context.grants_dir().to_path_buf());
    let previous = store.load(&spec.identity.digest);
    if previous
        .as_ref()
        .is_some_and(|record| record.satisfies(&spec.sid, spec.mask, identity))
    {
        return Outcome::Done;
    }
    if let Some(old) =
        previous.filter(|record| record.identity.is_some() && record.identity != identity)
    {
        // 同一路径换了一个目录（原目录被移走）：先按旧身份找到原目录撤掉，免得登记被覆盖后成了孤儿。
        revoke_relocated(&old, &|| job.should_stop());
    }
    let Ok(sid) = sid_bytes(&spec.sid) else {
        return Outcome::Failed;
    };
    let mut held = Vec::new();
    let mut outcome = Outcome::Failed;
    if hold_masked(spec, &mut held) {
        outcome = walk_and_record(spec, identity, &store, &sid, job);
    }
    for path in held.iter().rev() {
        if let Err(error) =
            with_root_lock(&spec.identity.path, path, || release(&spec.context, path))
        {
            tracing::warn!(%error, "sandbox grant job failed to restore a protected dir");
        }
    }
    outcome
}

fn hold_masked(spec: &GrantSpec, held: &mut Vec<PathBuf>) -> bool {
    for path in &spec.masked {
        if std::fs::create_dir_all(path).is_err() {
            return false;
        }
        if with_root_lock(&spec.identity.path, path, || detach(&spec.context, path)).is_err() {
            return false;
        }
        held.push(path.clone());
    }
    true
}

fn walk_and_record(
    spec: &GrantSpec,
    identity: Option<FileIdentity>,
    store: &GrantStore,
    sid: &[u8],
    job: &Job,
) -> Outcome {
    let record = GrantRecord::new(
        spec.identity.path.clone(),
        spec.identity.profile_name.clone(),
        spec.sid.clone(),
        spec.mask,
        identity,
    );
    // 先落盘再写 ACL：进程中途被杀，登记也在，清理、续铺都有据可依。
    if store.store(&spec.identity.digest, &record).is_err() {
        return Outcome::Failed;
    }
    let sids = [sid.to_vec()];
    let stop = || job.should_stop();
    let report = walk(&Walk {
        root: &spec.identity.path,
        mode: WalkMode::Grant { mask: spec.mask },
        sids: &sids,
        exclude: &[],
        locked: &spec.locked,
        processed: &job.processed,
        should_stop: &stop,
    });
    if report.cancelled {
        return Outcome::Cancelled;
    }
    if report.failure_count > 0 {
        // 铺不上的对象只是脚本访问不到（少授方向），不阻断运行。
        tracing::warn!(
            failures = report.failure_count,
            samples = ?report.failures,
            "sandbox persistent grant skipped some objects"
        );
    }
    match store.store(&spec.identity.digest, &record.completed()) {
        Ok(()) => Outcome::Done,
        Err(_) => Outcome::Failed,
    }
}

/// 取消工作区正在跑的任务并等它停下（阻塞，移除工作区 / 卸载清理用）；没有任务或已停下返回 `true`。
pub(super) fn cancel_and_wait(digest: &str, timeout: Duration) -> bool {
    let Some(job) = running(digest) else {
        return true;
    };
    job.cancel.store(true, Ordering::Relaxed);
    let deadline = Instant::now() + timeout;
    while job.outcome().is_none() {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    true
}

#[cfg(test)]
#[path = "windows_grant_job_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "windows_grant_timing_support.rs"]
mod timing_support;

#[cfg(test)]
#[path = "windows_grant_timing_tests.rs"]
mod timing_tests;
