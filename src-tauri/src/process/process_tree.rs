//! 命令级进程树：超时、取消、kill 时连同孙进程一起结束。
//!
//! 只结束最外层 shell 时，编译器、`ping` 这类孙进程会留在后台继续跑。这里给每条
//! 命令（或每个常驻会话）单独收一棵树：Windows 用**不带** `KILL_ON_JOB_CLOSE` 的
//! 嵌套 Job（保留 `BREAKAWAY_OK`），macOS 用进程组。树只在显式 [`ProcessTree::terminate`]
//! 时结束；句柄关闭不杀，避免误杀用户用 `Start-Process` 有意起的后台进程。
//!
//! 收编失败（嵌套 Job 不可用、进程已退出、开关关闭）一律回落到旧行为：只打 WARN，
//! 调用方照常只结束最外层进程，不报错。日志只带进程类别，不带命令全文。

/// 运行期关闭整树结束的环境变量：值为 [`TREE_KILL_DISABLE_ON`] 时回落到旧行为。
pub(crate) const TREE_KILL_DISABLE_ENV: &str = "STABLEDGE_DISABLE_TREE_KILL";
pub(crate) const TREE_KILL_DISABLE_ON: &str = "1";
/// 日志 code：收编进程树失败（已回落）。
pub(crate) const LOG_CODE_TREE_ATTACH_FAILED: &str = "PROCESS_TREE_ATTACH_FAILED";
/// 日志 code：结束进程树失败（调用方仍会结束最外层进程）。
pub(crate) const LOG_CODE_TREE_TERMINATE_FAILED: &str = "PROCESS_TREE_TERMINATE_FAILED";

/// 整树结束开关当前是否打开。
pub(crate) fn tree_kill_enabled() -> bool {
    tree_kill_enabled_with(std::env::var(TREE_KILL_DISABLE_ENV).ok().as_deref())
}

fn tree_kill_enabled_with(env_value: Option<&str>) -> bool {
    env_value != Some(TREE_KILL_DISABLE_ON)
}

/// spawn 前调用：macOS 让子进程自立进程组（之后才能按组结束）；Windows 无需准备。
pub(crate) fn prepare_tokio(cmd: &mut tokio::process::Command) {
    if tree_kill_enabled() {
        platform::prepare(cmd);
    }
}

/// 一棵被收编的进程树；未收编（回落）时所有操作都是空操作。
pub(crate) struct ProcessTree {
    #[cfg(windows)]
    job: Option<super::windows_job::KillOnDropJob>,
    #[cfg(unix)]
    group: Option<i32>,
    kind: &'static str,
}

impl ProcessTree {
    /// 未收编的树：调用方保持旧行为。
    pub(crate) fn disabled(kind: &'static str) -> Self {
        Self {
            #[cfg(windows)]
            job: None,
            #[cfg(unix)]
            group: None,
            kind,
        }
    }

    /// 收编一个刚 spawn 的 tokio 子进程（须先经 [`prepare_tokio`]）。
    pub(crate) fn adopt_tokio(child: &tokio::process::Child, kind: &'static str) -> Self {
        if !tree_kill_enabled() {
            return Self::disabled(kind);
        }
        platform::attach_child(child, kind)
    }

    /// 按 PID 收编（portable-pty 起的终端 shell 拿不到 tokio `Child`）。
    pub(crate) fn adopt_pid(pid: Option<u32>, kind: &'static str) -> Self {
        let Some(pid) = pid.filter(|_| tree_kill_enabled()) else {
            return Self::disabled(kind);
        };
        platform::attach_pid(pid, kind)
    }

    /// 是否真的收编了进程树（false 表示已回落）。
    #[cfg(test)]
    pub(crate) fn is_tracking(&self) -> bool {
        platform::is_tracking(self)
    }

    /// 结束整棵树；返回是否真的结束了（未收编或失败时 false，调用方照旧结束外层进程）。
    pub(crate) fn terminate(&self) -> bool {
        #[cfg(windows)]
        let result = self.job.as_ref().map(platform::terminate);
        #[cfg(unix)]
        let result = self.group.map(platform::terminate);
        match result {
            Some(Ok(())) => true,
            Some(Err(error)) => {
                tracing::warn!(
                    code = LOG_CODE_TREE_TERMINATE_FAILED,
                    kind = self.kind,
                    %error,
                    "结束进程树失败，只结束最外层进程"
                );
                false
            }
            None => false,
        }
    }
}

/// drop 时结束整棵树，除非先 [`Self::defuse`]：oneshot 超时与 future 被取消都走 drop。
pub(crate) struct TerminateOnDrop {
    tree: ProcessTree,
    armed: bool,
}

impl TerminateOnDrop {
    pub(crate) fn new(tree: ProcessTree) -> Self {
        Self { tree, armed: true }
    }

    /// 命令正常结束：只释放句柄，不结束仍在运行的后台进程。
    pub(crate) fn defuse(&mut self) {
        self.armed = false;
    }
}

impl Drop for TerminateOnDrop {
    fn drop(&mut self) {
        if self.armed {
            self.tree.terminate();
        }
    }
}

fn report_attach_failed(kind: &'static str, error: &std::io::Error) {
    tracing::warn!(
        code = LOG_CODE_TREE_ATTACH_FAILED,
        kind,
        %error,
        "进程树收编失败，回落为只结束最外层进程"
    );
}

#[cfg(windows)]
mod platform {
    use super::super::windows_job::KillOnDropJob;
    use super::{report_attach_failed, ProcessTree};
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::JOB_OBJECT_LIMIT_BREAKAWAY_OK;

    /// 与宿主 Job 一致允许 breakaway：安装器、浏览器带 `CREATE_BREAKAWAY_FROM_JOB` 起子进程，
    /// 不允许会直接启动失败。不带 `KILL_ON_JOB_CLOSE`：关句柄不杀。
    const TREE_JOB_FLAGS: u32 = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    /// 整树结束时写给每个进程的退出码。
    const TREE_KILLED_EXIT_CODE: u32 = 1;

    /// Windows 无需准备：子进程派生的进程自动继承 Job。
    pub(super) fn prepare(_cmd: &mut tokio::process::Command) {}

    pub(super) fn attach_child(child: &tokio::process::Child, kind: &'static str) -> ProcessTree {
        // 没有句柄说明进程已退出并被回收，无树可收。
        let Some(handle) = child.raw_handle() else {
            return ProcessTree::disabled(kind);
        };
        attach(kind, |job| job.assign_handle(handle as HANDLE))
    }

    pub(super) fn attach_pid(pid: u32, kind: &'static str) -> ProcessTree {
        attach(kind, |job| job.assign_pid(pid))
    }

    #[cfg(test)]
    pub(super) fn is_tracking(tree: &ProcessTree) -> bool {
        tree.job.is_some()
    }

    fn attach(
        kind: &'static str,
        assign: impl FnOnce(&KillOnDropJob) -> std::io::Result<()>,
    ) -> ProcessTree {
        let job = KillOnDropJob::create_explicit(TREE_JOB_FLAGS).and_then(|job| {
            assign(&job)?;
            Ok(job)
        });
        match job {
            Ok(job) => ProcessTree {
                job: Some(job),
                kind,
            },
            Err(error) => {
                report_attach_failed(kind, &error);
                ProcessTree::disabled(kind)
            }
        }
    }

    pub(super) fn terminate(job: &KillOnDropJob) -> std::io::Result<()> {
        job.terminate(TREE_KILLED_EXIT_CODE)
    }
}

#[cfg(unix)]
mod platform {
    use super::{report_attach_failed, ProcessTree};

    const SIGKILL: i32 = 9;
    /// 组里已没有进程：树已经结束，不算失败。
    const ESRCH: i32 = 3;
    /// `process_group(0)`：以子进程自己的 PID 新建进程组。
    const OWN_GROUP: i32 = 0;

    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
        fn getpgid(pid: i32) -> i32;
        fn getpgrp() -> i32;
    }

    /// 组号取子进程 PID：之后它派生的进程都留在这个组里（除非自己 setsid / setpgid 脱离）。
    /// 交互 shell 的作业控制会把每个前台作业放进新组，那些组靠 shell 转发的 SIGHUP 结束。
    pub(super) fn prepare(cmd: &mut tokio::process::Command) {
        std::os::unix::process::CommandExt::process_group(cmd.as_std_mut(), OWN_GROUP);
    }

    pub(super) fn attach_child(child: &tokio::process::Child, kind: &'static str) -> ProcessTree {
        match child.id() {
            Some(pid) => attach_pid(pid, kind),
            None => ProcessTree::disabled(kind),
        }
    }

    #[cfg(test)]
    pub(super) fn is_tracking(tree: &ProcessTree) -> bool {
        tree.group.is_some()
    }

    /// 只收编自立进程组的子进程（`setsid` / `process_group(0)` 之后组号等于 PID）；
    /// 否则按组结束会波及宿主自己所在的组。
    pub(super) fn attach_pid(pid: u32, kind: &'static str) -> ProcessTree {
        let Ok(pid) = i32::try_from(pid) else {
            return ProcessTree::disabled(kind);
        };
        let group = unsafe { getpgid(pid) };
        if group < 0 {
            // 进程已退出（极短命令）：无树可收，不必告警。
            return ProcessTree::disabled(kind);
        }
        if group != pid || group == unsafe { getpgrp() } {
            let error = std::io::Error::other("child is not a process group leader");
            report_attach_failed(kind, &error);
            return ProcessTree::disabled(kind);
        }
        ProcessTree {
            group: Some(group),
            kind,
        }
    }

    pub(super) fn terminate(group: i32) -> std::io::Result<()> {
        if group == unsafe { getpgrp() } {
            return Err(std::io::Error::other("refusing to signal the host group"));
        }
        if unsafe { kill(-group, SIGKILL) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(ESRCH) {
                return Err(error);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "process_tree_tests.rs"]
mod tests;
