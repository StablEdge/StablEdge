//! sidecar 子进程退出看守（11-23 加固 B1）。
//!
//! 原来 `Child` 放在 [`super::SidecarManager`] 里，只有 `stop` / `Drop` 才会清代际和 PID。
//! sidecar 自己崩了、被杀了，共享 holder 仍是旧值，之后的调用方还当它在跑。
//!
//! 这里让一个任务独占 `Child` 并 `wait()`：进程一退出（不论正常、崩溃还是被杀），立刻
//! - 把共享代际 holder 从**本进程的代际**清成 `None`（已换成新一代就不动）；
//! - 把共享 PID holder 从**本进程的 PID** 清零（同上）。
//!
//! 管道句柄不归这里管：子进程一退出 stdout 就 EOF，会话看护随即撤下这一代的句柄
//! （`pipe::lifecycle::retire`），拿着旧代际的请求一律回 `PIPE_PEER_GONE`。
//!
//! 意外退出（宿主没请它退、也没杀它）在清完之后再调 [`CrashHook`]，由上层决定要不要自动重启；
//! 优雅停止、强杀都不调。会话看护判定卡死（心跳连续没回）时经 [`ExitWatch::hung_hook`] 通知这里：
//! 杀掉子进程，同样按意外退出调 [`CrashHook`]。
//!
//! Linux 上 sidecar 自立进程组：它自己退出、被强杀、看守被丢弃，三种情形都连它再起的进程一起结束
//! （`process::host_job` 的 `wait_adopted`、`kill_adopted`），不留到宿主退出才由看门进程带走。
//!
//! 清完这些再删 Linux 上这次启动的解包目录（[`super::unpack_tmp`]），删完才算「退出了」。
//!
//! 主动停止走 [`ExitWatch::kill`]；看守被丢弃（`Drop`）时发送端随之丢弃，任务同样杀掉子进程。
//! 运行时已关闭、任务来不及跑时，`Child` 随任务一起析构，`kill_on_drop(true)` 兜底。

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::process::Child;
use tokio::sync::{oneshot, watch, Notify, RwLock};

use super::pipe::session::HungHook;

use super::unpack_tmp::UnpackDir;
use crate::process::host_job::{kill_adopted, wait_adopted};

/// 正在运行的 sidecar 子进程的看守。
pub(super) struct ExitWatch {
    kill_tx: Option<oneshot::Sender<()>>,
    exited: watch::Receiver<bool>,
    /// 宿主已请它优雅退出：之后的自行退出是预期内的，不报「意外退出」。
    expected: Arc<AtomicBool>,
    hung: Arc<Notify>,
}

/// 子进程意外退出后的回调，参数是退出的那一代的代际号。
pub type CrashHook = Arc<dyn Fn(u64) + Send + Sync>;

/// 看守要清理的共享状态。
pub(super) struct Holders {
    pub generation: Arc<RwLock<Option<u64>>>,
    pub pid: Arc<AtomicU32>,
    pub on_crash: Option<CrashHook>,
}

impl ExitWatch {
    /// 接管 `child`，在后台等它退出；`generation` 是这次 spawn 的代际号，`unpack` 是它的解包目录。
    pub(super) fn spawn(
        mut child: Child,
        generation: u64,
        holders: Holders,
        unpack: UnpackDir,
    ) -> Self {
        let pid = child.id().unwrap_or(0);
        let (kill_tx, kill_rx) = oneshot::channel::<()>();
        let (exited_tx, exited) = watch::channel(false);
        let expected = Arc::new(AtomicBool::new(false));
        let graceful = expected.clone();
        let hung = Arc::new(Notify::new());
        let unresponsive = hung.clone();
        tokio::spawn(async move {
            let crashed = tokio::select! {
                // Linux 上回收它之前先把它再起的同组进程结束（别的平台就是 `Child::wait`）。
                status = wait_adopted(&mut child) => {
                    let crashed = !graceful.load(Ordering::SeqCst);
                    if crashed {
                        // 没请它退出却自己退了：崩溃或被外部结束。
                        tracing::warn!(
                            code = super::codes::EXITED_UNEXPECTEDLY,
                            "Sidecar process exited on its own: {status:?}; generation {generation} released"
                        );
                    } else {
                        tracing::info!("Sidecar exited gracefully: {status:?}");
                    }
                    crashed
                }
                // 进程还在但已不回心跳：杀掉，宿主没请它退出时按崩溃处理。
                () = unresponsive.notified() => {
                    tracing::warn!(
                        code = super::codes::UNRESPONSIVE,
                        "Sidecar stopped answering heartbeats; killing generation {generation}"
                    );
                    let _ = kill_adopted(&mut child).await;
                    !graceful.load(Ordering::SeqCst)
                }
                // 发送端被丢弃（看守析构）也会走这里：同样杀掉。
                _ = kill_rx => {
                    // Linux 上 sidecar 自立进程组：连它起的进程一起结束（别的平台就是 `Child::kill`）。
                    let _ = kill_adopted(&mut child).await;
                    false
                }
            };
            release(generation, pid, &holders).await;
            unpack.release().await;
            let _ = exited_tx.send(true);
            if let (true, Some(hook)) = (crashed, &holders.on_crash) {
                hook(generation);
            }
        });
        Self {
            kill_tx: Some(kill_tx),
            exited,
            expected,
            hung,
        }
    }

    /// 交给会话看护：判定卡死时调它。
    pub(super) fn hung_hook(&self) -> HungHook {
        let hung = self.hung.clone();
        Arc::new(move || hung.notify_one())
    }

    /// 宿主即将请它优雅退出。
    pub(super) fn expect_exit(&self) {
        self.expected.store(true, Ordering::SeqCst);
    }

    /// 最多等 `timeout` 让子进程自己退出；退出了（且代际、PID 已清）返回 `true`。
    pub(super) async fn wait_exit(&mut self, timeout: Duration) -> bool {
        matches!(
            tokio::time::timeout(timeout, self.exited.wait_for(|done| *done)).await,
            Ok(Ok(_))
        )
    }

    /// 强制结束子进程并等看守清理完。
    pub(super) async fn kill(mut self) {
        if let Some(tx) = self.kill_tx.take() {
            let _ = tx.send(());
        }
        let _ = self.exited.wait_for(|done| *done).await;
    }
}

/// 只清属于本进程的值：holder 已被新进程改写时不动它。
async fn release(generation: u64, pid: u32, holders: &Holders) {
    if pid != 0 {
        let _ = holders
            .pid
            .compare_exchange(pid, 0, Ordering::Relaxed, Ordering::Relaxed);
    }
    {
        let mut slot = holders.generation.write().await;
        if *slot == Some(generation) {
            *slot = None;
        }
    }
}

#[cfg(test)]
#[path = "exit_watch_tests.rs"]
mod tests;

#[cfg(all(test, target_os = "linux"))]
#[path = "exit_watch_linux_tests.rs"]
mod linux_tests;
