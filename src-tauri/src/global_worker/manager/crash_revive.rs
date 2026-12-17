//! 槽位里的 Worker 进程已退出时的统一处理：计入崩溃预算，然后重拉。
//!
//! 同一个死进程只记一次崩溃。重拉失败时 `?` 直接返回，死进程留在槽位里，下一次调用
//! 还会看到它；以前每次都记，一次真实崩溃加两次重拉失败就凑满 `CRASH_BUDGET` 被隔离，
//! 而全局服务的隔离会写库、不会自己恢复。现在进程上带「已记过」标记：再见到它只重拉。

use std::future::Future;

use super::process::WorkerProcess;
use super::GlobalWorkerManager;

impl GlobalWorkerManager {
    /// 进程还活着时什么都不做。已退出时：没记过就记一次崩溃（超预算原样返回隔离错误，
    /// 不重拉），再调 `respawn` 拉起新进程替换槽位里的死进程；重拉失败原样返回该错误。
    ///
    /// 标记只在记账成功（未隔离）后打上：隔离时不打，下一次调用照旧走记账、照旧拿到
    /// 隔离错误，而不是凭标记绕过隔离去重拉。
    pub(super) async fn revive_if_exited<F, Fut>(
        &self,
        process: &mut WorkerProcess,
        key: &str,
        global_service: Option<(&str, &str)>,
        respawn: F,
    ) -> Result<(), String>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<WorkerProcess, String>>,
    {
        if !process.has_exited()? {
            return Ok(());
        }
        if !process.crash_recorded {
            let stderr_tail = process.stderr_tail.snapshot();
            self.record_crash(key, global_service, &stderr_tail).await?;
            process.crash_recorded = true;
        }
        *process = respawn().await?;
        Ok(())
    }

    /// 测试用：`key` 当前记在账上的崩溃次数（不按窗口过滤）。
    #[cfg(test)]
    pub(crate) async fn crash_count_for_test(&self, key: &str) -> usize {
        self.crashes.lock().await.get(key).map_or(0, Vec::len)
    }
}

#[cfg(test)]
#[path = "crash_revive_tests.rs"]
mod tests;
