//! 宿主级 Job Object：收编宿主自己启动的辅助子进程，宿主一结束就由系统把它们带走。
//!
//! tokio 的 `kill_on_drop` 只在 `Child` 被正常 drop 时生效；宿主 abort、堆损坏或被
//! 强杀时根本没有 drop，shell 命令、终端、office worker 这类子进程会留成孤儿，继续
//! 占着安装目录里的 `node.exe` / `rg.exe` 等文件，覆盖安装因此失败。Job 句柄在宿主
//! 进程结束时由系统关闭，`KILL_ON_JOB_CLOSE` 随即结束 Job 里的整棵进程树，不依赖
//! 宿主自己还能执行代码。
//!
//! Linux 没有 Job，由 [`super::host_watchdog`] 的看门进程做同一件事：这里把子进程登记
//! 给它，宿主一结束它就按进程组把登记过的进程结束。macOS 上仍是空操作。
//!
//! 启动辅助进程优先用 [`spawn_adopted`]：它在 Linux 上先让子进程自立进程组再收编，
//! 子进程自己又起的进程才会被一起带走。宿主自己要中途停掉它时用 [`kill_adopted`]，
//! 等它自己退出时用 [`wait_adopted`]，轮询它退没退时用不阻塞的 [`try_wait_adopted`]。
//!
//! 只收编宿主的辅助进程。用户主动打开的外部程序（外部编辑器、系统浏览器、文件管理器）
//! 不进来，宿主退出不该带走它们。收编失败只记日志，子进程照常运行。
//!
//! 常驻进程（sidecar、本地 MCP 服务）在 Windows 上各有专属的 Job，句柄跟着各自的管理对象，
//! 不进宿主 Job。Linux 上没有对应的东西，它们用 [`spawn_watched`]，或者 [`lead_own_group`]
//! 加 [`watch_pid`]，同样登记给看门进程；这三个入口在别的平台上不做额外的事。

/// 日志里区分是哪一类子进程没能收编。
pub(crate) const KIND_SHELL: &str = "shell";
pub(crate) const KIND_TERMINAL: &str = "terminal";
pub(crate) const KIND_OFFICE_WORKER: &str = "office_worker";
pub(crate) const KIND_GLOBAL_WORKER: &str = "global_worker";
pub(crate) const KIND_AI_RUNTIME: &str = "ai_runtime";
pub(crate) const KIND_CHANNEL_CONNECTOR: &str = "channel_connector";
pub(crate) const KIND_SEARCH: &str = "workspace_search";
pub(crate) const KIND_MEDIA_FFMPEG: &str = "media_ffmpeg";
/// 常驻进程，只在 Linux 上登记（见模块说明）。
pub(crate) const KIND_SIDECAR: &str = "sidecar";
/// Windows 上本地 MCP 服务在启动处直接进专属 Job，用不到这个名字。
#[cfg(not(target_os = "windows"))]
pub(crate) const KIND_MCP_SERVER: &str = "mcp_server";
/// Agent 后台浏览器。Windows 上它在启动处直接进专属 Job，用不到这个名字。
#[cfg(target_os = "linux")]
pub(crate) const KIND_AGENT_BROWSER: &str = "agent_browser";
/// 专用 Chrome：用户看得见的那个窗口，全应用一个，只有 Linux 上有。和后台浏览器分开起名，
/// 日志里能看出被看门进程带走的是哪一种。
#[cfg(target_os = "linux")]
pub(crate) const KIND_SHARED_BROWSER: &str = "shared_browser";

/// 启动一个辅助子进程并收编，调用方不用分两步写。
///
/// Linux 上看门进程是按进程组结束的，所以先让子进程自立进程组（组号等于它的进程号）；
/// 不这样做的话只能结束它本人，它再起的进程会留下来。其他平台启动前不做额外准备。
pub(crate) fn spawn_adopted(
    command: &mut tokio::process::Command,
    kind: &str,
) -> std::io::Result<tokio::process::Child> {
    lead_own_group(command);
    let child = command.spawn()?;
    adopt_tokio(&child, kind);
    Ok(child)
}

/// 启动一个常驻进程：Linux 上自立进程组并登记给看门进程，其他平台只是照常启动。
pub(crate) fn spawn_watched(
    command: &mut tokio::process::Command,
    kind: &str,
) -> std::io::Result<tokio::process::Child> {
    lead_own_group(command);
    let child = command.spawn()?;
    watch_pid(child.id(), kind);
    Ok(child)
}

/// 让将要启动的进程自立进程组（只在 Linux 上）。进程不由本模块启动时（如交给 rmcp 启动的
/// 本地 MCP 服务），启动前调这个，启动后调 [`watch_pid`]。
pub(crate) fn lead_own_group(command: &mut tokio::process::Command) {
    #[cfg(target_os = "linux")]
    std::os::unix::process::CommandExt::process_group(command.as_std_mut(), OWN_PROCESS_GROUP);
    #[cfg(not(target_os = "linux"))]
    let _ = command;
}

/// 按进程号把常驻进程登记给看门进程（只在 Linux 上）。
pub(crate) fn watch_pid(pid: Option<u32>, kind: &str) {
    #[cfg(target_os = "linux")]
    super::host_watchdog::register(pid, kind);
    #[cfg(not(target_os = "linux"))]
    let _ = (pid, kind);
}

/// 主动停掉一个经 [`spawn_adopted`] / [`spawn_watched`] 启动的子进程，并等它被回收。
///
/// Linux 上这类子进程自立了进程组：先把整个组结束，它再起的进程才不会一直留到宿主退出、
/// 由看门进程来带走（取消一次安装不该留下进程）。其他平台和 `Child::kill` 一样。
pub(crate) async fn kill_adopted(child: &mut tokio::process::Child) -> std::io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        // 还没回收的子进程才有进程号，这时号不会已经换人。
        let killed = child.id().map(super::host_watchdog::kill_group_led_by);
        if let Some(Err(error)) = killed {
            tracing::warn!(%error, "按进程组结束子进程失败，它再起的进程可能留到宿主退出");
        }
    }
    child.kill().await
}

/// 立刻结束 `pid` 领着的整个进程组（只在 Linux 上有）。给不经 tokio `Child` 管的子进程用
/// （如 Agent 后台浏览器，它要自己摆文件描述符，由标准库的 `Command` 启动）。
///
/// 调用方要保证 `pid` 是自己还没回收的子进程，这样号不会已经换人。`pid` 不是组长时不动手，
/// 组里已经没人不算失败。
#[cfg(target_os = "linux")]
pub(crate) fn kill_group_of_child(pid: u32) -> std::io::Result<()> {
    super::host_watchdog::kill_group_led_by(pid)
}

/// `process_group(0)`：以子进程自己的进程号新建进程组。自己用标准库 `Command` 启动子进程的
/// 模块（如 Agent 后台浏览器）也用这一个，不各写一份。
#[cfg(target_os = "linux")]
pub(crate) const OWN_PROCESS_GROUP: i32 = 0;

/// 收编一个刚 spawn 的 tokio 子进程。
pub(crate) fn adopt_tokio(child: &tokio::process::Child, kind: &str) {
    #[cfg(target_os = "windows")]
    windows::adopt_tokio(child, kind);
    #[cfg(target_os = "linux")]
    super::host_watchdog::register(child.id(), kind);
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let _ = (child, kind);
}

/// 按 PID 收编（如 portable-pty 起的终端 shell，拿不到 tokio `Child`）。
pub(crate) fn adopt_pid(pid: Option<u32>, kind: &str) {
    #[cfg(target_os = "windows")]
    windows::adopt_pid(pid, kind);
    #[cfg(target_os = "linux")]
    super::host_watchdog::register(pid, kind);
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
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

/// 等子进程自己退出（或不阻塞地看它退没退）；Linux 上回收它之前先把它再起的同组进程结束。
#[path = "host_job_wait.rs"]
mod wait;
pub(crate) use wait::{try_wait_adopted, wait_adopted};

/// 测试用：让 `sh` 起的子进程报告自己的进程组、再起一个后台进程，各调用点的测试共用。
#[cfg(all(test, target_os = "linux"))]
#[path = "host_job_group_probe.rs"]
pub(crate) mod group_probe;

#[cfg(all(test, target_os = "linux"))]
#[path = "host_job_linux_tests.rs"]
mod linux_tests;
