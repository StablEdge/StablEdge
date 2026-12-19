//! 宿主级 Job Object：收编宿主自己启动的辅助子进程，宿主一结束就由系统把它们带走。
//!
//! tokio 的 `kill_on_drop` 只在 `Child` 被正常 drop 时生效；宿主 abort、堆损坏或被
//! 强杀时根本没有 drop，shell 命令、终端、office worker 这类子进程会留成孤儿，继续
//! 占着安装目录里的 `node.exe` / `rg.exe` 等文件，覆盖安装因此失败。Job 句柄在宿主
//! 进程结束时由系统关闭，`KILL_ON_JOB_CLOSE` 随即结束 Job 里的整棵进程树，不依赖
//! 宿主自己还能执行代码。
//!
//! 只收编宿主的辅助进程。用户主动打开的外部程序（外部编辑器、系统浏览器、文件管理器）
//! 不进来，宿主退出不该带走它们。收编失败只记日志，子进程照常运行。

/// 日志里区分是哪一类子进程没能收编。
pub(crate) const KIND_SHELL: &str = "shell";
pub(crate) const KIND_TERMINAL: &str = "terminal";
pub(crate) const KIND_OFFICE_WORKER: &str = "office_worker";
pub(crate) const KIND_GLOBAL_WORKER: &str = "global_worker";
pub(crate) const KIND_AI_RUNTIME: &str = "ai_runtime";
pub(crate) const KIND_CHANNEL_CONNECTOR: &str = "channel_connector";
pub(crate) const KIND_SEARCH: &str = "workspace_search";
pub(crate) const KIND_MEDIA_FFMPEG: &str = "media_ffmpeg";

/// 收编一个刚 spawn 的 tokio 子进程。
pub(crate) fn adopt_tokio(child: &tokio::process::Child, kind: &str) {
    #[cfg(target_os = "windows")]
    windows::adopt_tokio(child, kind);
    // macOS：登记给子进程守望进程（保护清单 §89）。
    #[cfg(target_os = "macos")]
    super::child_reaper_macos::adopt(child.id(), kind);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (child, kind);
}

/// 按 PID 收编（如 portable-pty 起的终端 shell，拿不到 tokio `Child`）。
pub(crate) fn adopt_pid(pid: Option<u32>, kind: &str) {
    #[cfg(target_os = "windows")]
    windows::adopt_pid(pid, kind);
    #[cfg(target_os = "macos")]
    super::child_reaper_macos::adopt(pid, kind);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (pid, kind);
}

#[cfg(target_os = "windows")]
mod windows {
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::JOB_OBJECT_LIMIT_BREAKAWAY_OK;

    use super::super::windows_job::KillOnDropJob;

    /// 允许子进程用 `CREATE_BREAKAWAY_FROM_JOB` 脱离：有些程序（安装器、浏览器）启动
    /// 子进程时带这个标志，不允许的话它们会直接启动失败。
    pub(super) const HOST_JOB_EXTRA_FLAGS: u32 = JOB_OBJECT_LIMIT_BREAKAWAY_OK;

    /// 静态变量不会被 drop：句柄一直开到宿主进程结束，由系统关闭。
    static HOST_JOB: OnceLock<Option<KillOnDropJob>> = OnceLock::new();

    pub(super) fn host_job() -> Option<&'static KillOnDropJob> {
        HOST_JOB
            .get_or_init(|| match KillOnDropJob::create(HOST_JOB_EXTRA_FLAGS) {
                Ok(job) => Some(job),
                Err(error) => {
                    tracing::warn!(%error, "创建宿主 Job 失败，宿主崩溃时子进程可能残留");
                    None
                }
            })
            .as_ref()
    }

    pub(super) fn adopt_tokio(child: &tokio::process::Child, kind: &str) {
        // 没有句柄说明进程已经退出并被回收，无需收编。
        let Some(handle) = child.raw_handle() else {
            return;
        };
        if let Some(job) = host_job() {
            report(kind, job.assign_handle(handle as HANDLE));
        }
    }

    pub(super) fn adopt_pid(pid: Option<u32>, kind: &str) {
        let Some(pid) = pid else {
            return;
        };
        if let Some(job) = host_job() {
            report(kind, job.assign_pid(pid));
        }
    }

    fn report(kind: &str, result: std::io::Result<()>) {
        if let Err(error) = result {
            tracing::warn!(kind, %error, "子进程未能收编进宿主 Job，宿主崩溃时可能残留");
        }
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use std::time::Duration;

    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;

    use super::super::windows_job::KillOnDropJob;
    use super::*;

    const WAIT_EXIT: Duration = Duration::from_secs(10);

    fn long_running() -> tokio::process::Command {
        let mut cmd = tokio::process::Command::new("cmd");
        cmd.args(["/C", "ping", "-n", "60", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .kill_on_drop(true);
        crate::process::no_window::apply_tokio(&mut cmd);
        cmd
    }

    fn in_job(child: &tokio::process::Child, job: &KillOnDropJob) -> bool {
        let mut result = 0;
        let ok = unsafe {
            IsProcessInJob(
                child.raw_handle().unwrap() as HANDLE,
                job.raw(),
                &mut result,
            )
        };
        assert_ne!(ok, 0, "IsProcessInJob 调用失败");
        result != 0
    }

    #[tokio::test]
    async fn adopt_tokio_puts_child_into_host_job() {
        let mut child = long_running().spawn().expect("spawn");
        adopt_tokio(&child, KIND_SHELL);
        let job = windows::host_job().expect("host job");
        assert!(in_job(&child, job));
        child.kill().await.expect("kill");
    }

    #[tokio::test]
    async fn adopt_pid_puts_process_into_host_job() {
        let mut child = long_running().spawn().expect("spawn");
        adopt_pid(child.id(), KIND_TERMINAL);
        let job = windows::host_job().expect("host job");
        assert!(in_job(&child, job));
        child.kill().await.expect("kill");
    }

    #[test]
    fn adopt_pid_without_pid_is_noop() {
        adopt_pid(None, KIND_TERMINAL);
    }

    /// 宿主崩溃时系统关闭 Job 句柄；这里用同样标志的独立 Job 模拟关闭，进程必须被结束。
    #[tokio::test]
    async fn closing_job_terminates_adopted_process() {
        let mut child = long_running().spawn().expect("spawn");
        let job = KillOnDropJob::create(windows::HOST_JOB_EXTRA_FLAGS).expect("job");
        job.assign_handle(child.raw_handle().unwrap() as HANDLE)
            .expect("assign");
        drop(job);
        // ping 本要跑约一分钟；能在超时内 wait 到就说明是被 Job 结束的。
        // 系统按 KILL_ON_JOB_CLOSE 结束进程时退出码是 0，不能拿它判断。
        tokio::time::timeout(WAIT_EXIT, child.wait())
            .await
            .expect("Job 关闭后进程应立即退出")
            .expect("wait");
    }
}
