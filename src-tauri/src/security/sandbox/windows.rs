//! Skill 脚本的 AppContainer 运行流程（仅 Windows）。
//!
//! 每个工作区一个固定身份（`windows_identity`）：profile 不再每次新建、用完删除，工作区上的读写
//! 授权只铺一次（`windows_grant_job`），之后的运行直接复用。一次运行的顺序：
//!
//! 1. 断开工作区里的受保护目录 P（`windows_acl_deny`，快路径只改 P 一层）。必须在任何授权之前：
//!    授权一旦先铺进 P 的子树，只改 P 一层就挡不住。
//! 2. 确保持久授权已铺好；首次在后台线程铺，最多等 `PREPARE_WAIT`，没铺完返回 `Preparing`。
//! 3. 本次运行的临时授权（程序、只读 / 可执行根、额外可写根、临时根），按（SID，路径）引用计数。
//! 4. 加入同 SID 的联网租约（`windows_network_share`），再核验遮挡（`windows_mask_verify`），
//!    不通过 fail closed，脚本不启动。
//! 5. 起进程、等结束；先撤网络、再撤临时授权，最后恢复 P。恢复失败优先于运行结果上报。
//!
//! 所有同步 ACL 操作都在 `spawn_blocking` 里做，不占 tokio worker。

use super::protected::{ContainedProtected, ProtectedKind};
use super::windows_acl::{DIRECTORY_READ, DIRECTORY_READ_WRITE, FILE_READ_EXECUTE};
use super::windows_acl_deny::{log_acl_timing, mask_protected, AclStage};
use super::windows_acl_detach::DetachContext;
use super::windows_grant_job::{ensure, GrantSpec, PREPARE_WAIT};
use super::windows_identity::{comparable, WorkspaceIdentity};
use super::windows_launch::{launch_and_wait, placeholder_capability_sids};
use super::windows_mask_verify::{forbidden_sids, verify};
use super::windows_network_share::join;
use super::windows_run_grants::RunGrants;
use super::{SandboxCommand, SandboxError, SandboxPolicy};
use crate::security::exec::OneshotOutput;
use rappct::sid::AppContainerSid;
use rappct::AppContainerProfile;
use std::path::{Path, PathBuf};

const PROFILE_DISPLAY_NAME: &str = "Skill script";

/// 不需要遮挡的运行（测试用）：残留标记与授权登记放临时目录；跑完撤掉持久授权、删掉 profile，
/// 不在开发机上留下测试工作区的授权。
#[cfg(test)]
pub(super) async fn execute(
    command: SandboxCommand,
    policy: &SandboxPolicy,
) -> Result<OneshotOutput, SandboxError> {
    let unused = std::env::temp_dir().join("stabledge-sandbox-detach-unused");
    let context = DetachContext::new(unused, super::windows_acl_image::write_aces);
    let result = execute_masked_with(command, policy, &[], context.clone()).await;
    if let Some(workspace) = policy.writable_roots.first().cloned() {
        let cleanup = tokio::task::spawn_blocking(move || {
            super::windows_grant_cleanup::revoke_workspace(&context, &workspace)
        });
        let _ = cleanup.await;
    }
    result
}

/// `masked` 是可写根包住的受保护目录，启动前遮挡（见 `windows_acl_deny`）。
pub(super) async fn execute_masked(
    command: SandboxCommand,
    policy: &SandboxPolicy,
    masked: &[ContainedProtected],
) -> Result<OneshotOutput, SandboxError> {
    execute_masked_with(command, policy, masked, DetachContext::production()).await
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, SandboxError> + Send + 'static,
) -> Result<T, SandboxError> {
    tokio::task::spawn_blocking(job)
        .await
        .map_err(|_| SandboxError::Setup)?
}

/// 同 [`execute_masked`]，残留标记目录、授权登记与恢复写盘由调用方给（测试用临时目录）。
pub(super) async fn execute_masked_with(
    command: SandboxCommand,
    policy: &SandboxPolicy,
    masked: &[ContainedProtected],
    context: DetachContext,
) -> Result<OneshotOutput, SandboxError> {
    let workspace = policy
        .writable_roots
        .first()
        .cloned()
        .ok_or(SandboxError::Setup)?;
    let (identity, profile) = blocking(move || {
        let identity = WorkspaceIdentity::resolve(&workspace).map_err(|_| SandboxError::Setup)?;
        let profile = AppContainerProfile::ensure(
            &identity.profile_name,
            PROFILE_DISPLAY_NAME,
            Some(PROFILE_DISPLAY_NAME),
        )
        .map_err(|_| SandboxError::Setup)?;
        Ok((identity, profile))
    })
    .await?;
    // 1. 先断开 P（失败时 mask_protected 已自行撤回）。
    let masks = {
        let (sid, items, owned_policy) = (profile.sid.clone(), masked.to_vec(), policy.clone());
        let (program, ctx) = (command.program.clone(), context.clone());
        blocking(move || mask_protected(&sid, &items, &owned_policy, &program, ctx)).await?
    };
    let result = run_masked(&identity, &profile, command, policy, masked, &context).await;
    // 5. 最后恢复 P；恢复失败优先上报。
    blocking(move || masks.finish()).await?;
    result
}

async fn run_masked(
    identity: &WorkspaceIdentity,
    profile: &AppContainerProfile,
    command: SandboxCommand,
    policy: &SandboxPolicy,
    masked: &[ContainedProtected],
    context: &DetachContext,
) -> Result<OneshotOutput, SandboxError> {
    let sid = profile.sid.as_string().to_owned();
    let run_roots = run_roots(&command.program, policy);
    // 2. 持久授权。
    let spec = GrantSpec {
        identity: identity.clone(),
        sid: sid.clone(),
        mask: DIRECTORY_READ_WRITE,
        masked: masked
            .iter()
            .filter(|item| comparable(&item.writable_root) == identity.key)
            .map(|item| item.path.clone())
            .collect(),
        locked: run_roots
            .iter()
            .map(|root| comparable(&super::windows_acl::lock_key(root)))
            .collect(),
        context: context.clone(),
    };
    ensure(spec, PREPARE_WAIT).await?;
    // 3. 本次运行的临时授权。
    let grants = {
        let (owned_sid, program, owned_policy) =
            (profile.sid.clone(), command.program.clone(), policy.clone());
        blocking(move || grant_run(&owned_sid, &program, &owned_policy)).await?
    };
    // 4. 联网租约 + 核验（核验要知道令牌里有没有 internetClient）。
    let network = match join(&identity.profile_name, &sid, &policy.network).await {
        Ok(network) => network,
        Err(error) => {
            release(grants).await;
            return Err(error);
        }
    };
    let app_data: Vec<PathBuf> = masked
        .iter()
        .filter(|item| item.kind == ProtectedKind::AppData)
        .map(|item| item.path.clone())
        .collect();
    let online = network.is_online();
    let verify_sid = sid.clone();
    let verified = blocking(move || {
        let forbidden = forbidden_sids(&verify_sid, &placeholder_capability_sids()?, online)?;
        verify(&app_data, &run_roots, &forbidden)
    })
    .await;
    let result = match verified {
        Ok(()) => launch_and_wait(profile, command, policy, &network).await,
        Err(error) => Err(error),
    };
    // 先撤网络，再撤临时授权。
    drop(network);
    release(grants).await;
    result
}

/// 在阻塞线程里撤临时授权（失败只记日志，见 `RunGrants::release_all`）。
async fn release(grants: RunGrants) {
    let _ = blocking(move || {
        drop(grants);
        Ok(())
    })
    .await;
}

/// 本次运行要单独授权的根（核验时它们的子树不查不清）；工作区本身走持久授权，不在其列。
fn run_roots(program: &Path, policy: &SandboxPolicy) -> Vec<PathBuf> {
    let mut roots = vec![program.to_path_buf(), policy.temp_root.clone()];
    roots.extend(program.parent().map(Path::to_path_buf));
    roots.extend(policy.readonly_roots.iter().cloned());
    roots.extend(policy.executable_roots.iter().cloned());
    roots.extend(policy.writable_roots.iter().skip(1).cloned());
    roots
}

fn grant_run(
    sid: &AppContainerSid,
    program: &Path,
    policy: &SandboxPolicy,
) -> Result<RunGrants, SandboxError> {
    let started = std::time::Instant::now();
    let mut grants = RunGrants::new(sid);
    grants.file(program, FILE_READ_EXECUTE)?;
    if let Some(parent) = program.parent() {
        grants.directory(parent, FILE_READ_EXECUTE)?;
    }
    for root in &policy.readonly_roots {
        grants.directory(root, DIRECTORY_READ)?;
    }
    for root in &policy.executable_roots {
        grants.directory(root, FILE_READ_EXECUTE)?;
    }
    for root in policy.writable_roots.iter().skip(1) {
        grants.directory(root, DIRECTORY_READ_WRITE)?;
    }
    grants.directory(&policy.temp_root, DIRECTORY_READ_WRITE)?;
    log_acl_timing(
        AclStage::WritableGrant,
        started,
        policy.writable_roots.len(),
    );
    Ok(grants)
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
