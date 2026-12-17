//! 单个根的监听：notify 回调只把原始事件塞进通道，去抖与合并在独立线程里做。
//!
//! 回调跑在 notify 自己的线程上，不能在里面做 IO 或加锁等待；所以只转发。
//! 句柄被丢掉时 watcher 随之释放，回调里的发送端也跟着没了，工作线程收到断开后自行退出。

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

use super::batch::{Batch, BatchTiming};
use super::constants::{LOG_TARGET, WORKER_THREAD_NAME};
use super::ignore_rules::IgnoreRules;
use super::types::FsWatchChangedPayload;

/// 把一批变化交给前端；生产环境是 `emit_to(窗口)`，测试里收集到内存。
pub type Sink = Arc<dyn Fn(FsWatchChangedPayload) + Send + Sync>;

/// 一个活着的监听。丢掉即停止；`dead` 为真表示它已因出错自行停下，等待登记表清理。
pub struct WatchHandle {
    _watcher: Option<RecommendedWatcher>,
    dead: Arc<AtomicBool>,
}

impl WatchHandle {
    pub fn is_dead(&self) -> bool {
        self.dead.load(Ordering::Acquire)
    }

    /// 测试用：不带真实 watcher 的句柄。
    #[cfg(test)]
    pub fn detached(dead: Arc<AtomicBool>) -> Self {
        Self {
            _watcher: None,
            dead,
        }
    }
}

/// 没有待出的批时，阻塞等事件的上限；只用于周期性醒来，不影响延迟。
const IDLE_WAIT: Duration = Duration::from_secs(3600);

/// 开始监听 `root`（递归）。路径不存在、句柄不够、系统拒绝都返回错误，调用方记日志后跳过。
pub fn spawn(root: &Path, wire_root: String, sink: Sink) -> Result<WatchHandle, String> {
    if !root.is_dir() {
        return Err(format!("监听根不存在或不是目录: {}", root.display()));
    }
    let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
    let mut watcher = notify::recommended_watcher(move |result| {
        let _ = tx.send(result);
    })
    .map_err(|error| format!("创建监听失败: {error}"))?;
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|error| format!("监听目录失败: {error}"))?;
    let dead = Arc::new(AtomicBool::new(false));
    let worker_dead = Arc::clone(&dead);
    let root = root.to_path_buf();
    std::thread::Builder::new()
        .name(WORKER_THREAD_NAME.to_string())
        .spawn(move || {
            run_loop(&root, &wire_root, &rx, &sink, BatchTiming::default());
            worker_dead.store(true, Ordering::Release);
        })
        .map_err(|error| format!("启动监听线程失败: {error}"))?;
    Ok(WatchHandle {
        _watcher: Some(watcher),
        dead,
    })
}

/// 去抖主循环。通道断开（句柄被丢）正常退出；notify 报错则推一条 `stopped` 后退出。
pub fn run_loop(
    root: &Path,
    wire_root: &str,
    rx: &Receiver<notify::Result<Event>>,
    sink: &Sink,
    timing: BatchTiming,
) {
    let mut rules = IgnoreRules::load(root);
    let mut batch = Batch::new(timing);
    loop {
        let wait = batch.wait_for(Instant::now()).unwrap_or(IDLE_WAIT);
        match rx.recv_timeout(wait) {
            Ok(Ok(event)) => {
                if batch.absorb(&rules, &event, Instant::now()).rules_changed {
                    rules = IgnoreRules::load(root);
                }
            }
            Ok(Err(error)) => {
                tracing::warn!(target: LOG_TARGET, "监听出错，停止该根的监听: {error}");
                let mut last = batch
                    .take(wire_root)
                    .unwrap_or_else(|| FsWatchChangedPayload {
                        root: wire_root.to_string(),
                        ..FsWatchChangedPayload::default()
                    });
                last.stopped = true;
                sink(last);
                return;
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if batch.due(Instant::now()) {
            if let Some(payload) = batch.take(wire_root) {
                sink(payload);
            }
        }
    }
}
