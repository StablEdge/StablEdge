use std::mem::size_of;

use tokio::process::Child;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
};

/// Windows Job Object 句柄。[`Self::create`] 建的 Job 在句柄关闭时结束整棵进程树；
/// [`Self::create_explicit`] 建的 Job 关句柄不杀，只在调用 [`Self::terminate`] 时结束。
pub(crate) struct KillOnDropJob(HANDLE);

// The handle value is immutable; Windows permits querying/closing it from any thread.
unsafe impl Send for KillOnDropJob {}
unsafe impl Sync for KillOnDropJob {}

impl KillOnDropJob {
    pub(crate) fn attach(child: &Child) -> std::io::Result<Self> {
        let process = child.raw_handle().ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "sidecar process handle unavailable",
            )
        })? as HANDLE;
        Self::attach_handle(process)
    }

    fn attach_handle(process: HANDLE) -> std::io::Result<Self> {
        let job = Self::create(0)?;
        job.assign_handle(process)?;
        Ok(job)
    }

    /// 建一个空的 kill-on-close Job；`extra_flags` 叠加在 `KILL_ON_JOB_CLOSE` 之上。
    pub(crate) fn create(extra_flags: u32) -> std::io::Result<Self> {
        Self::create_with_limits(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | extra_flags)
    }

    /// 建一个**不带** `KILL_ON_JOB_CLOSE` 的空 Job：关句柄时 Job 里的进程照常运行，
    /// 要结束整棵树必须显式调用 [`Self::terminate`]。`flags` 原样作为限制标志。
    pub(crate) fn create_explicit(flags: u32) -> std::io::Result<Self> {
        Self::create_with_limits(flags)
    }

    /// 结束 Job 里的全部进程（含之后由它们派生、仍留在 Job 里的子孙）。
    pub(crate) fn terminate(&self, exit_code: u32) -> std::io::Result<()> {
        if unsafe { TerminateJobObject(self.0, exit_code) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    /// Job 里还活着的进程数（`TerminateJobObject` 异步生效，调用方据此等它清空）。
    pub(crate) fn active_processes(&self) -> std::io::Result<u32> {
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        let queried = unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut _,
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                std::ptr::null_mut(),
            )
        };
        if queried == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(info.ActiveProcesses)
    }

    fn create_with_limits(flags: u32) -> std::io::Result<Self> {
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        // 先包进 guard：后续任一步失败都由 Drop 关句柄。
        let job = Self(handle);

        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = flags;
        let configured = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if configured == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }

    pub(crate) fn assign_handle(&self, process: HANDLE) -> std::io::Result<()> {
        if unsafe { AssignProcessToJobObject(self.0, process) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    pub(crate) fn assign_pid(&self, pid: u32) -> std::io::Result<()> {
        let process = unsafe {
            OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_INFORMATION,
                0,
                pid,
            )
        };
        if process.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let assigned = self.assign_handle(process);
        // job 不持有进程句柄，赋值完即可释放（进程本身由 job 保管）。
        unsafe {
            CloseHandle(process);
        }
        assigned
    }

    #[cfg(test)]
    pub(crate) fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for KillOnDropJob {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
