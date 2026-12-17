//! 在调用线程上等 zbus 的 future（总线 I/O 由 zbus 自己的执行器线程推动，这里只停下等唤醒），
//! 以及让等用户在系统框里操作的 `request` 能被 `cancel_pending` 打断。

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::task::{Context, Poll, Wake, Waker};
use std::thread::Thread;
use std::time::{Duration, Instant};

struct ThreadWaker(Thread);

impl Wake for ThreadWaker {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.0.unpark();
    }
}

fn thread_waker() -> Waker {
    Waker::from(Arc::new(ThreadWaker(std::thread::current())))
}

/// `Pending::wait` 为什么没等到结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Interrupted {
    Cancelled,
    TimedOut,
}

/// 一直轮询到完成、`stop()` 为真或过了 `deadline`；`stop` 在每次被唤醒后看一眼。
fn poll_until<F: Future>(
    future: F,
    deadline: Instant,
    stop: impl Fn() -> bool,
) -> Result<F::Output, Interrupted> {
    let mut future = std::pin::pin!(future);
    let waker = thread_waker();
    let mut cx = Context::from_waker(&waker);
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut cx) {
            return Ok(output);
        }
        if stop() {
            return Err(Interrupted::Cancelled);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(Interrupted::TimedOut);
        }
        std::thread::park_timeout(left);
    }
}

pub(super) fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = std::pin::pin!(future);
    let waker = thread_waker();
    let mut cx = Context::from_waker(&waker);
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut cx) {
            return output;
        }
        std::thread::park();
    }
}

struct Entry {
    thread: Thread,
    cancelled: AtomicBool,
}

fn pending() -> MutexGuard<'static, HashMap<u64, Arc<Entry>>> {
    static PENDING: OnceLock<Mutex<HashMap<u64, Arc<Entry>>>> = OnceLock::new();
    PENDING
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// 一次正在进行的 `request`；登记在当前线程上，drop 时注销。
pub(super) struct Pending {
    id: u64,
    entry: Arc<Entry>,
}

impl Pending {
    pub(super) fn register() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let entry = Arc::new(Entry {
            thread: std::thread::current(),
            cancelled: AtomicBool::new(false),
        });
        pending().insert(id, Arc::clone(&entry));
        Self { id, entry }
    }

    pub(super) fn is_cancelled(&self) -> bool {
        self.entry.cancelled.load(Ordering::SeqCst)
    }

    /// 等 `future` 完成，最多等 `limit`；被 `cancel_all` 打断时返回 `Cancelled`。
    pub(super) fn wait<F: Future>(
        &self,
        future: F,
        limit: Duration,
    ) -> Result<F::Output, Interrupted> {
        poll_until(future, Instant::now() + limit, || self.is_cancelled())
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        pending().remove(&self.id);
    }
}

/// 打断此刻所有在等的 `request`；之后才开始的不受影响。
pub(super) fn cancel_all() {
    for entry in pending().values() {
        entry.cancelled.store(true, Ordering::SeqCst);
        // 先置位再唤醒：对方要么在 park 前看到标志，要么被这次 unpark 叫醒后看到。
        entry.thread.unpark();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::pending as never;

    const LONG: Duration = Duration::from_secs(600);

    #[test]
    fn block_on_returns_ready_values() {
        assert_eq!(block_on(async { 7 }), 7);
    }

    #[test]
    fn waiting_gives_up_at_the_deadline() {
        let deadline = Instant::now() + Duration::from_millis(10);
        assert_eq!(
            poll_until(never::<()>(), deadline, || false),
            Err(Interrupted::TimedOut)
        );
        assert_eq!(poll_until(async { 1 }, deadline, || true), Ok(1));
    }

    /// 全局登记表只在这一个测试里用，免得并行的测试互相取消。
    #[test]
    fn cancel_all_interrupts_waiting_requests_only() {
        let waiter = std::thread::spawn(|| {
            let request = Pending::register();
            request.wait(never::<()>(), LONG)
        });
        // 等对方登记上；登记前就取消的话这里会一直等，而不是误报通过。
        while pending().is_empty() {
            std::thread::sleep(Duration::from_millis(5));
        }
        cancel_all();
        assert_eq!(waiter.join().unwrap(), Err(Interrupted::Cancelled));
        assert!(pending().is_empty());
        assert!(!Pending::register().is_cancelled());
    }
}
