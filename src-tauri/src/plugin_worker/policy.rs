use super::types::WorkerExecutionPolicy;
use crate::plugin::manifest::{
    PluginWorkerExecutionPolicy, PluginWorkerIsolation, PluginWorkerManifest,
};

/// 请求的放宽档没有用户授权时 broker 返回的错误码。
pub const PLUGIN_WORKER_POLICY_DENIED: &str = "PLUGIN_WORKER_POLICY_DENIED";

/// 宿主代 Worker 发起调用（定时触发、启动、顶栏等）时该用哪一档执行策略。
/// 推导顺序与前端 `resolveWorkerPolicy` 一致：`isolation: "dev_unrestricted"` 优先得
/// `unrestricted`，否则按 `execution_policy` 得 `trusted` / `sandbox`。
/// 只做推导不做授权：放宽档是否放行仍由 [`authorize_policy`] 按用户授权决定。
pub fn worker_execution_policy(worker: &PluginWorkerManifest) -> WorkerExecutionPolicy {
    if worker.isolation == PluginWorkerIsolation::DevUnrestricted {
        return WorkerExecutionPolicy::Unrestricted;
    }
    match worker.execution_policy {
        PluginWorkerExecutionPolicy::Sandbox => WorkerExecutionPolicy::Sandbox,
        PluginWorkerExecutionPolicy::Trusted => WorkerExecutionPolicy::Trusted,
    }
}

/// 「本电脑模式」：不是 manifest 里声明的档位，而是按 [`worker_execution_policy`] 推导为
/// `unrestricted` 的 Worker。工作室预览的勾选列表与登记写入都按这条判断。
pub fn runs_on_this_computer(worker: &PluginWorkerManifest) -> bool {
    worker_execution_policy(worker) == WorkerExecutionPolicy::Unrestricted
}

/// 宿主拉起这一档 Worker 时是否走 OS 沙箱启动器 `plugin::process::spawn_worker`（Windows 上是
/// AppContainer，启动参数见 `plugin/process/windows_options.rs`）。只有 `unrestricted` 在
/// `global_worker::manager::spawn` 里直接起普通子进程。两条路都经 `process::no_window` 隐藏控制台。
pub fn launches_in_os_sandbox(policy: WorkerExecutionPolicy) -> bool {
    policy != WorkerExecutionPolicy::Unrestricted
}

/// `sandbox` 始终可用；`trusted` / `unrestricted` 只看用户对该 Worker 的显式授权，
/// 不区分发布者是否签名——风险提示由授权弹窗承担。
pub fn authorize_policy(
    requested: WorkerExecutionPolicy,
    user_granted: bool,
) -> Result<(), &'static str> {
    match requested {
        WorkerExecutionPolicy::Sandbox => Ok(()),
        WorkerExecutionPolicy::Trusted | WorkerExecutionPolicy::Unrestricted if user_granted => {
            Ok(())
        }
        WorkerExecutionPolicy::Trusted | WorkerExecutionPolicy::Unrestricted => {
            Err(PLUGIN_WORKER_POLICY_DENIED)
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::plugin::manifest::{PluginWorkerActivation, PluginWorkerResourceLimits};

    /// id 为 `main` 的最小 Worker 声明；各调用点的策略测试共用。
    pub(crate) fn worker(
        isolation: PluginWorkerIsolation,
        execution_policy: PluginWorkerExecutionPolicy,
    ) -> PluginWorkerManifest {
        PluginWorkerManifest {
            id: "main".to_owned(),
            entrypoint: "payload/workers/main.js".to_owned(),
            protocol_version: "2.0".to_owned(),
            isolation,
            activation: PluginWorkerActivation::OnDemand,
            resource_limits: PluginWorkerResourceLimits {
                memory_mb: 128,
                cpu_percent: 10,
                max_inflight: 1,
            },
            execution_policy,
            host_only_methods: Vec::new(),
        }
    }

    #[test]
    fn dev_unrestricted_isolation_wins_over_declared_policy() {
        for declared in [
            PluginWorkerExecutionPolicy::Sandbox,
            PluginWorkerExecutionPolicy::Trusted,
        ] {
            assert_eq!(
                worker_execution_policy(&worker(PluginWorkerIsolation::DevUnrestricted, declared)),
                WorkerExecutionPolicy::Unrestricted,
                "{declared:?}"
            );
        }
    }

    #[test]
    fn sandboxed_isolation_keeps_declared_policy() {
        for (declared, expected) in [
            (
                PluginWorkerExecutionPolicy::Sandbox,
                WorkerExecutionPolicy::Sandbox,
            ),
            (
                PluginWorkerExecutionPolicy::Trusted,
                WorkerExecutionPolicy::Trusted,
            ),
        ] {
            assert_eq!(
                worker_execution_policy(&worker(PluginWorkerIsolation::SandboxedPlugin, declared)),
                expected
            );
        }
    }

    #[test]
    fn only_unrestricted_skips_the_os_sandbox_launcher() {
        assert!(launches_in_os_sandbox(WorkerExecutionPolicy::Sandbox));
        assert!(launches_in_os_sandbox(WorkerExecutionPolicy::Trusted));
        assert!(!launches_in_os_sandbox(WorkerExecutionPolicy::Unrestricted));
    }

    #[test]
    fn sandbox_is_always_available() {
        assert!(authorize_policy(WorkerExecutionPolicy::Sandbox, false).is_ok());
    }

    #[test]
    fn wider_policies_require_user_grant() {
        for policy in [
            WorkerExecutionPolicy::Trusted,
            WorkerExecutionPolicy::Unrestricted,
        ] {
            assert!(authorize_policy(policy, true).is_ok());
            assert_eq!(
                authorize_policy(policy, false),
                Err(PLUGIN_WORKER_POLICY_DENIED)
            );
        }
    }
}
