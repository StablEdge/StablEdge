//! 本地 Skill 运行与内置授权的阻塞准备步骤（查表、路径校验、快照）。Q-87 起这些
//! 步骤一律经 [`blocking`] 放进 `spawn_blocking`，不再占用异步工作线程。

use super::error::SkillScriptError;
use super::snapshot_cache::{SnapshotCache, SnapshotHome, SnapshotLease};
use super::types::{BuiltinGrantRequest, SkillScriptExecuteRequest};
use super::validation::{
    canonical_skill_root, find_skill, resolve_script, skill_manifest_name, validate_identity,
    validate_skill,
};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// 快照准备预算（Q-94）：网关总超时 = 脚本上限 `SANDBOX_MAX_TIMEOUT_SECS` + 本预算。取自
/// `protocol/skill-script-v1` 生成的契约常量，Sidecar 的网关超时用的是同一份生成值。
const SNAPSHOT_PREPARE_BUDGET_SECS: u64 =
    super::generated_contract::SKILL_SCRIPT_SNAPSHOT_PREPARE_BUDGET_SECONDS as u64;
/// 从准备预算里留给运行后归还快照（核对目录清单）和 HTTP 往返的余量，保证准备超时
/// 一定先于 Sidecar 的网关超时返回，用户看到的是专用错误码而不是网关断开。
const SNAPSHOT_FINISH_RESERVE_SECS: u64 = 5;
/// 准备阶段（查表、路径校验、哈希、建快照）单独计时的上限。
pub(super) const SNAPSHOT_PREPARE_DEADLINE: Duration =
    Duration::from_secs(SNAPSHOT_PREPARE_BUDGET_SECS - SNAPSHOT_FINISH_RESERVE_SECS);

/// 准备阶段限时：超过 `deadline` 返回 [`SkillScriptError::SnapshotPrepareTimeout`]（`deadline`
/// 由调用方传入，测试注入短时限）。只是不再等它：已进阻塞线程池的任务照常跑完，建好的快照
/// 留在缓存里，重试即命中；它的租约随任务结束丢弃，快照转为空闲、可被淘汰。
pub(super) async fn within_deadline<T>(
    deadline: Duration,
    job: impl Future<Output = Result<T, SkillScriptError>>,
) -> Result<T, SkillScriptError> {
    tokio::time::timeout(deadline, job)
        .await
        .map_err(|_| SkillScriptError::SnapshotPrepareTimeout)?
}

/// 在阻塞线程池里执行；任务 panic / 被取消时按执行失败处理。
pub(super) async fn blocking<T, F>(job: F) -> Result<T, SkillScriptError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, SkillScriptError> + Send + 'static,
{
    tokio::task::spawn_blocking(job)
        .await
        .map_err(|_| SkillScriptError::Execution)?
}

/// 一次本地 Skill 运行的已校验输入。`lease` 持有期间快照不被淘汰、不可改写。
pub(super) struct LocalRun {
    pub lease: SnapshotLease,
    pub cache_root: PathBuf,
    /// 快照内的脚本（canonical，已确认位于快照的 `scripts/` 内）。
    pub script: PathBuf,
    /// canonical 源目录；内置 Skill 消费授权时按它核对。
    pub source_root: PathBuf,
    pub is_builtin: bool,
}

/// 查注册表、校验源目录，取得内容哈希等于 `expected_dir_hash` 的快照并在其中解析脚本。
/// 快照放在本账号的缓存根（`home`，在 user_root 之外）；顺带清掉 user_root 下升级前的旧缓存根。
pub(super) fn prepare_local_run(
    snapshots: &SnapshotCache,
    user_root: &Path,
    home: &SnapshotHome,
    request: &SkillScriptExecuteRequest,
) -> Result<LocalRun, SkillScriptError> {
    let skill = find_skill(user_root, &request.skill_name)?;
    let source_root = validate_skill(user_root, &skill, request)?;
    snapshots.purge_legacy_once(user_root);
    let cache_root = snapshots.account_root(home)?;
    let lease = snapshots.acquire(&cache_root, &source_root, &request.expected_dir_hash)?;
    let script = resolve_script(lease.root(), &request.path)?;
    Ok(LocalRun {
        lease,
        cache_root,
        script,
        source_root,
        is_builtin: skill.is_builtin,
    })
}

/// 内置 Skill 授权的身份校验，返回 canonical 源目录。
///
/// 注册表行、请求方给的路径、目录哈希、`SKILL.md` 名字必须一致。哈希经快照缓存核对：
/// 命中已锁住的快照时不重算（之后运行的正是那份字节）；未命中对源目录现算哈希、从源目录
/// 读 `SKILL.md`，不建快照（留到执行时再建，授权不承担复制耗时）。
pub(super) fn verify_builtin_source(
    snapshots: &SnapshotCache,
    user_root: &Path,
    home: &SnapshotHome,
    request: &BuiltinGrantRequest,
) -> Result<PathBuf, SkillScriptError> {
    validate_identity(
        &request.thread_id,
        &request.skill_name,
        &request.expected_dir_hash,
    )?;
    let skill = find_skill(user_root, &request.skill_name)?;
    if !skill.enabled {
        return Err(SkillScriptError::Disabled);
    }
    if !skill.is_builtin || skill.dir_hash != request.expected_dir_hash {
        return Err(SkillScriptError::HashMismatch);
    }
    let canonical = canonical_skill_root(&skill)?;
    let supplied = Path::new(&request.source_path)
        .canonicalize()
        .map_err(|_| SkillScriptError::PathInvalid)?;
    if supplied != canonical {
        return Err(SkillScriptError::HashMismatch);
    }
    snapshots.purge_legacy_once(user_root);
    let (verified_root, _lease) = snapshots.verify_for_grant(
        &snapshots.existing_account_root(home),
        &canonical,
        &request.expected_dir_hash,
    )?;
    // 授权只校验身份（注册表、目录 hash、SKILL.md 名字一致）。不要求 `scripts/` 存在：
    // 纯文档型内置 Skill（docx / pptx / xlsx / plugin-creator）没有脚本目录，load 时的
    // 授权若在这里失败，Python 侧会 fail-closed 拒绝加载整个 Skill。脚本必须位于
    // `scripts/` 内由执行时的 `resolve_script` 强制，没有该目录时会以 OutsideScripts 拒绝。
    if skill_manifest_name(&verified_root).as_deref() != Some(skill.name.as_str()) {
        return Err(SkillScriptError::PathInvalid);
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 归还余量必须为正：常量之间的关系在编译期就校验。
    const _: () = assert!(SNAPSHOT_FINISH_RESERVE_SECS > 0);

    /// 准备计时从生成的预算里扣出归还余量：两端一致性由 `check:codegen` 保证，这里只看宿主内部的扣减。
    #[test]
    fn prepare_deadline_leaves_a_finish_reserve_inside_the_budget() {
        assert!(SNAPSHOT_PREPARE_DEADLINE < Duration::from_secs(SNAPSHOT_PREPARE_BUDGET_SECS));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn slow_prepare_returns_its_own_timeout_code() {
        let (_release, wait) = std::sync::mpsc::channel::<()>();
        let job = blocking(move || {
            let _ = wait.recv();
            Ok(())
        });
        let error = within_deadline(Duration::from_millis(10), job)
            .await
            .unwrap_err();
        assert!(matches!(error, SkillScriptError::SnapshotPrepareTimeout));
    }
}
