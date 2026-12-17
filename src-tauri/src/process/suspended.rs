//! 挂起创建 → 收进 Job → 恢复：堵住「进程已经开始跑、还没进 Job」的窗口。
//!
//! 只拿得到 PID 的场景（例如 rmcp 的 `TokioChildProcess` 不暴露进程句柄）用这里：
//! 以 `CREATE_SUSPENDED` 创建，主线程一行代码都没跑，自然派生不出孙进程；
//! 收进 Job 之后再按 PID 恢复它的线程。

use std::io;

use tokio::process::Command;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

/// `ResumeThread` 失败时的返回值（`(DWORD)-1`）。
const RESUME_FAILED: u32 = u32::MAX;
/// 快照遍历时不需要指定进程（线程快照总是全系统的）。
const SNAPSHOT_ALL_PROCESSES: u32 = 0;

/// 不弹窗口 + 挂起创建。会覆盖此前设置的 creation flags，所以调用方不要再叠加 `no_window`。
/// 取值统一在 `no_window`，这里不再自己拼 flags。
pub(crate) fn apply_tokio(cmd: &mut Command) {
    crate::process::no_window::apply_tokio_suspended(cmd);
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn resume_thread(thread_id: u32) -> io::Result<()> {
    let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, thread_id) };
    if thread.is_null() {
        return Err(io::Error::last_os_error());
    }
    let thread = OwnedHandle(thread);
    if unsafe { ResumeThread(thread.0) } == RESUME_FAILED {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// 恢复 `pid` 的全部线程；一个线程都没恢复到算失败（进程会一直挂着）。
pub(crate) fn resume_process(pid: u32) -> io::Result<()> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, SNAPSHOT_ALL_PROCESSES) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = OwnedHandle(snapshot);
    let mut entry = THREADENTRY32 {
        dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut resumed = 0usize;
    let mut last_error: Option<io::Error> = None;
    let mut more = unsafe { Thread32First(snapshot.0, &mut entry) } != 0;
    while more {
        if entry.th32OwnerProcessID == pid {
            match resume_thread(entry.th32ThreadID) {
                Ok(()) => resumed += 1,
                Err(error) => last_error = Some(error),
            }
        }
        more = unsafe { Thread32Next(snapshot.0, &mut entry) } != 0;
    }
    if resumed > 0 {
        return Ok(());
    }
    Err(last_error.unwrap_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            "no thread to resume for the process",
        )
    }))
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use windows_sys::Win32::System::JobObjects::IsProcessInJob;

    use super::super::windows_job::KillOnDropJob;
    use super::*;

    const WAIT_EXIT: Duration = Duration::from_secs(10);
    const STILL_SUSPENDED_PROBE: Duration = Duration::from_millis(300);

    fn suspended_exit() -> Command {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "exit", "0"])
            .stdout(std::process::Stdio::null())
            .kill_on_drop(true);
        apply_tokio(&mut cmd);
        cmd
    }

    #[tokio::test]
    async fn suspended_child_joins_job_before_running() {
        let mut child = suspended_exit().spawn().expect("spawn");
        tokio::time::sleep(STILL_SUSPENDED_PROBE).await;
        assert!(
            child.try_wait().expect("try_wait").is_none(),
            "挂起的进程不应自行退出"
        );
        let pid = child.id().expect("pid");
        let job = KillOnDropJob::create(0).expect("job");
        job.assign_pid(pid).expect("assign");
        let mut in_job = 0;
        let ok = unsafe {
            IsProcessInJob(
                child.raw_handle().unwrap() as HANDLE,
                job.raw(),
                &mut in_job,
            )
        };
        assert_ne!(ok, 0, "IsProcessInJob 调用失败");
        assert_ne!(in_job, 0);
        resume_process(pid).expect("resume");
        tokio::time::timeout(WAIT_EXIT, child.wait())
            .await
            .expect("恢复后进程应很快退出")
            .expect("wait");
    }

    #[test]
    fn resume_unknown_pid_fails() {
        // Windows 的 PID 都是 4 的倍数，这个值不会对应任何进程。
        const NO_SUCH_PID: u32 = u32::MAX;
        assert!(resume_process(NO_SUCH_PID).is_err());
    }
}
