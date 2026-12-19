use super::call_temp::CallTempHome;
use super::error::{map_sandbox_error, sandbox_error_code, SkillScriptError};
use super::grants::{BuiltinGrantStore, BUILTIN_GRANT_IDLE_TTL};
use super::prepare::{
    blocking, prepare_local_run, verify_builtin_source, within_deadline, LocalRun,
    SNAPSHOT_PREPARE_DEADLINE,
};
use super::runtime::{attach_network, resolve_command};
use super::snapshot_cache::{SnapshotAccount, SnapshotCache, SnapshotHome};
use super::types::{
    BuiltinGrantRequest, BuiltinGrantResponse, BuiltinRevokeRequest, BuiltinRevokeResponse,
    ScriptWorkspace, SkillScriptExecuteRequest, SkillScriptExecuteResponse,
};
use super::validation::validate_request;
#[cfg(not(feature = "me"))]
use crate::enterprise_skills::scripts::ScriptVault;
use crate::security::sandbox::{
    SandboxExecutor, SandboxPolicy, SANDBOX_DEFAULT_CPU_PERCENT, SANDBOX_DEFAULT_MEMORY_BYTES,
    SANDBOX_MAX_OUTPUT_BYTES,
};
use crate::state::AccountScopeSnapshot;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug)]
pub struct SkillScriptService {
    grants: BuiltinGrantStore,
    executor: SandboxExecutor,
    /// sealed 企业 Skill 脚本仓（只属于团队版）。
    #[cfg(not(feature = "me"))]
    pub(super) vault: Arc<ScriptVault>,
    /// 本地 Skill 的已校验运行快照（Q-87）。
    snapshots: Arc<SnapshotCache>,
    /// 快照基目录 `<本机应用目录>/ss`（Q-94，在 user_root 之外）；取不到时为 `None`，运行时 fail-closed。
    snapshot_base: Option<PathBuf>,
    /// 每次调用的临时目录建在哪（Linux 在本机应用目录下，其他平台是系统临时目录）。
    call_temp: Arc<CallTempHome>,
}

/// 一次沙盒运行的全部输入；本地 Skill 与 sealed Skill 两条路径在此汇合。
pub(super) struct SandboxRun<'a> {
    pub skill_root: PathBuf,
    pub script: PathBuf,
    pub argv: &'a [String],
    pub timeout_seconds: u64,
    pub network_hosts: &'a [String],
    pub fingerprint: String,
}

impl SkillScriptService {
    /// `vault` 是 sealed 脚本仓，只有团队版传；Me 只有本地 Skill 脚本。
    pub fn new(
        #[cfg(not(feature = "me"))] vault: Arc<ScriptVault>,
        snapshot_base: Option<PathBuf>,
        call_temp: CallTempHome,
    ) -> Self {
        Self {
            grants: BuiltinGrantStore::default(),
            executor: SandboxExecutor,
            #[cfg(not(feature = "me"))]
            vault,
            snapshots: Arc::new(SnapshotCache::new()),
            snapshot_base,
            call_temp: Arc::new(call_temp),
        }
    }

    /// 账号 `scope` 的快照位置（按物理租户键与用户键定位 `<u8>`）。
    fn snapshot_home(&self, scope: &AccountScopeSnapshot) -> SnapshotHome {
        SnapshotHome {
            base: self.snapshot_base.clone(),
            account: SnapshotAccount::of(scope),
        }
    }

    /// 内置 Skill 授权：身份校验见 `prepare::verify_builtin_source`，在阻塞线程池里执行。
    pub async fn grant_builtin(
        &self,
        scope: &AccountScopeSnapshot,
        request: BuiltinGrantRequest,
    ) -> Result<BuiltinGrantResponse, SkillScriptError> {
        let (snapshots, home) = (Arc::clone(&self.snapshots), self.snapshot_home(scope));
        let user_root = scope.user_root.clone();
        let (canonical, request) = blocking(move || {
            let canonical = verify_builtin_source(&snapshots, &user_root, &home, &request)?;
            Ok((canonical, request))
        })
        .await?;
        self.grants.grant(
            &request.thread_id,
            &request.skill_name,
            &request.expected_dir_hash,
            &canonical,
        );
        Ok(BuiltinGrantResponse {
            granted: true,
            expires_in_seconds: BUILTIN_GRANT_IDLE_TTL.as_secs(),
        })
    }

    /// 放掉账号 `scope` 快照缓存上的全部锁（Q-87）。账号切换的 teardown 里调用：快照已不在
    /// user_root 里（Q-94），认领改名或复制旧根不受它影响；放锁是为了不再占着旧账号的快照。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn release_snapshots(&self, scope: &AccountScopeSnapshot) {
        let (snapshots, home) = (Arc::clone(&self.snapshots), self.snapshot_home(scope));
        let released = blocking(move || {
            snapshots.release_account(&home);
            Ok(())
        });
        if released.await.is_err() {
            tracing::warn!("failed to release skill snapshot locks");
        }
    }

    /// storage reset：按 `<u8>` 找到账号 `scope` 的快照缓存根，放锁后删除（Q-94）。删不掉只记
    /// 日志：剩下的目录还留着 `.account`，下次 reset 再删。
    pub async fn purge_snapshots(&self, scope: &AccountScopeSnapshot) {
        let (snapshots, home) = (Arc::clone(&self.snapshots), self.snapshot_home(scope));
        match blocking(move || Ok(snapshots.purge_account(&home))).await {
            Ok(Ok(removed)) => tracing::info!(removed, "purged skill snapshot cache"),
            Ok(Err(error)) => tracing::warn!(%error, "failed to purge skill snapshot cache"),
            Err(_) => tracing::warn!("failed to purge skill snapshot cache"),
        }
    }

    pub fn revoke_builtin(&self, request: BuiltinRevokeRequest) -> BuiltinRevokeResponse {
        BuiltinRevokeResponse {
            revoked: self
                .grants
                .revoke(request.thread_id.trim(), request.skill_name.as_deref()),
        }
    }

    pub async fn execute(
        &self,
        scope: &AccountScopeSnapshot,
        resource_dir: &Path,
        workspace: &ScriptWorkspace,
        request: SkillScriptExecuteRequest,
    ) -> Result<SkillScriptExecuteResponse, SkillScriptError> {
        validate_request(&request)?;
        let (snapshots, home) = (Arc::clone(&self.snapshots), self.snapshot_home(scope));
        let user_root = scope.user_root.clone();
        // 准备阶段单独计时（Q-94）：超时返回专用码，后台构建继续，重试命中缓存。
        let prepare = blocking(move || {
            let run = prepare_local_run(&snapshots, &user_root, &home, &request)?;
            Ok((run, request))
        });
        let (run, request) = within_deadline(SNAPSHOT_PREPARE_DEADLINE, prepare).await?;
        let outcome = self
            .run_prepared(resource_dir, workspace, &request, &run)
            .await;
        let LocalRun {
            lease, cache_root, ..
        } = run;
        let snapshots = Arc::clone(&self.snapshots);
        // 快照在阻塞线程里归还（核对目录清单、可能删除）。运行中被塞进新文件则本次结果作废。
        if !blocking(move || Ok(snapshots.finish(&cache_root, lease))).await? {
            tracing::warn!("skill snapshot changed during run; result discarded");
            return Err(SkillScriptError::HashMismatch);
        }
        outcome
    }

    /// 消费内置授权（如需）后在沙盒里运行快照内的脚本。
    async fn run_prepared(
        &self,
        resource_dir: &Path,
        workspace: &ScriptWorkspace,
        request: &SkillScriptExecuteRequest,
        run: &LocalRun,
    ) -> Result<SkillScriptExecuteResponse, SkillScriptError> {
        if run.is_builtin
            && !self.grants.consume(
                &request.thread_id,
                &request.skill_name,
                &request.expected_dir_hash,
                &run.source_root,
            )
        {
            return Err(SkillScriptError::BuiltinGrantRequired);
        }
        self.run_in_sandbox(
            resource_dir,
            workspace,
            SandboxRun {
                skill_root: run.lease.root().to_path_buf(),
                script: run.script.clone(),
                argv: &request.argv,
                timeout_seconds: request.timeout_seconds,
                network_hosts: &request.network_hosts,
                fingerprint: hex_fingerprint(&request.skill_name, &request.path),
            },
        )
        .await
    }

    /// 可写根的落点检查不在这里做：统一由 `SandboxPolicy::validate` 拦，本地与 sealed 两条路径都经过它。
    pub(super) async fn run_in_sandbox(
        &self,
        resource_dir: &Path,
        workspace: &ScriptWorkspace,
        run: SandboxRun<'_>,
    ) -> Result<SkillScriptExecuteResponse, SkillScriptError> {
        let SandboxRun {
            skill_root,
            script,
            argv,
            timeout_seconds,
            network_hosts,
            fingerprint,
        } = run;
        let protected = &workspace.protected;
        let workspace = workspace
            .root
            .canonicalize()
            .map_err(|_| SkillScriptError::WorkspaceUnavailable)?;
        if !workspace.is_dir() {
            return Err(SkillScriptError::WorkspaceUnavailable);
        }
        let temp = self.call_temp.create_off_thread(&workspace).await?;
        let mut runtime = resolve_command(resource_dir, &script, argv, &workspace, temp.path())?;
        temp.check_roots(&skill_root, &runtime).await?;
        // 代理要活到脚本结束，所以绑定到具名变量而不是 `_`。
        let (_proxy, network) = attach_network(&mut runtime.command, network_hosts).await?;
        let mut readonly_roots = vec![skill_root, runtime.runtime_root];
        readonly_roots.extend(runtime.executable_roots.iter().cloned());
        let policy = SandboxPolicy {
            readonly_roots,
            executable_roots: runtime.executable_roots,
            writable_roots: vec![workspace],
            temp_root: temp.path().to_path_buf(),
            network,
            runtime: runtime.kind,
            timeout_secs: timeout_seconds,
            max_output_bytes: SANDBOX_MAX_OUTPUT_BYTES,
            memory_bytes: SANDBOX_DEFAULT_MEMORY_BYTES,
            cpu_percent: SANDBOX_DEFAULT_CPU_PERCENT,
        };
        let started = std::time::Instant::now();
        let outcome = self
            .executor
            .execute(runtime.command, policy, protected)
            .await;
        let duration_ms = started.elapsed().as_millis() as u64;
        // 前面提前返回或本次调用被取消时，由守卫析构兜底。
        temp.remove_off_thread().await;
        let output = match outcome {
            Ok(output) => output,
            Err(error) => {
                tracing::warn!(
                    script_fingerprint = %fingerprint,
                    runtime = ?runtime.kind,
                    sandbox_error = sandbox_error_code(&error),
                    duration_ms,
                    "skill script sandbox failed"
                );
                return Err(map_sandbox_error(error));
            }
        };
        tracing::info!(
            script_fingerprint = %fingerprint,
            runtime = ?runtime.kind,
            duration_ms = output.duration_ms,
            exit_code = output.exit_code,
            truncated = output.truncated,
            "skill script completed"
        );
        Ok(SkillScriptExecuteResponse {
            status: "completed".to_string(),
            exit_code: output.exit_code,
            stdout: output.stdout,
            stderr: output.stderr,
            duration_ms: output.duration_ms,
            truncated: output.truncated,
            replayed: false,
        })
    }
}

pub(super) fn hex_fingerprint(skill_name: &str, path: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(skill_name.as_bytes());
    digest.update([0]);
    digest.update(path.as_bytes());
    format!("{:x}", digest.finalize())[..16].to_owned()
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
