//! 系统钥匙串调用的时限。
//!
//! Linux 上 `keyring` 库的读写删是同步 D-Bus 调用，碰上一个没人理的解锁框会一直等。
//! 这里把每次调用放到独立线程上跑、调用方最多等 [`CALL_TIMEOUT`]；超时就先回错误，
//! 那条线程留在后台等它自己回来。还没回来的线程到了 [`MAX_STUCK_CALLS`] 条，后面的调用
//! 不再开新线程，直接报超时，免得线程越积越多。
//!
//! 进来之前先探一遍钥匙串（见 `availability`）：没有存处或锁着时直接报对应的错，不去碰
//! `keyring` 库，也就不会弹框。凭据改存文件时（见 `backend`）探测直接放行，`Entry::new`
//! 开出来的是文件条目。Windows、macOS 不走这些，照旧直接开条目。
// 执行器只在 Linux 上接进调用路径；其余平台只有单测用到。
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use crate::security::error::{KeyringLockedReason, SecurityError};

/// 每次系统钥匙串调用最多等这么久。正常一次存取在一秒以内。
const CALL_TIMEOUT: Duration = Duration::from_secs(8);
/// 超时后还没回来的调用最多留这么多条。
const MAX_STUCK_CALLS: usize = 1;
const WORKER_THREAD_NAME: &str = "keyring-call";
const WORKER_LOST: &str = "keyring call ended without a result";

#[cfg(target_os = "linux")]
static SYSTEM_KEYRING_RUNNER: BoundedRunner = BoundedRunner::new(CALL_TIMEOUT, MAX_STUCK_CALLS);

/// 调用没有跑完的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunRefusal {
    /// 已有调用卡在后台，这次没有开始。
    Busy,
    /// 这次调用超过时限没回来。
    TimedOut,
    /// 工作线程没能开起来，或者跑到一半崩了。
    WorkerLost,
}

enum CallState {
    Pending,
    Abandoned,
    Done,
}

/// 有时限的同步调用执行器；`run` 要求 `'static`，实际只用静态实例。
pub(crate) struct BoundedRunner {
    timeout: Duration,
    max_stuck: usize,
    stuck: AtomicUsize,
}

fn lock(state: &Mutex<CallState>) -> MutexGuard<'_, CallState> {
    state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl BoundedRunner {
    pub(crate) const fn new(timeout: Duration, max_stuck: usize) -> Self {
        Self {
            timeout,
            max_stuck,
            stuck: AtomicUsize::new(0),
        }
    }

    /// 超时后还在后台没回来的调用数。
    pub(crate) fn stuck_calls(&self) -> usize {
        self.stuck.load(Ordering::SeqCst)
    }

    pub(crate) fn run<T, F>(&'static self, job: F) -> Result<T, RunRefusal>
    where
        T: Send + 'static,
        F: FnOnce() -> T + Send + 'static,
    {
        if self.stuck_calls() >= self.max_stuck {
            return Err(RunRefusal::Busy);
        }
        let state = Arc::new(Mutex::new(CallState::Pending));
        let worker_state = Arc::clone(&state);
        let (sender, receiver) = mpsc::sync_channel(1);
        let spawned = std::thread::Builder::new()
            .name(WORKER_THREAD_NAME.to_owned())
            .spawn(move || {
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
                let mut guard = lock(&worker_state);
                if matches!(*guard, CallState::Abandoned) {
                    self.stuck.fetch_sub(1, Ordering::SeqCst);
                    return;
                }
                *guard = CallState::Done;
                if let Ok(value) = outcome {
                    // 通道容量是 1，只发这一次，不会阻塞。
                    let _ = sender.send(value);
                }
            });
        if spawned.is_err() {
            return Err(RunRefusal::WorkerLost);
        }
        match receiver.recv_timeout(self.timeout) {
            Ok(value) => Ok(value),
            Err(RecvTimeoutError::Disconnected) => Err(RunRefusal::WorkerLost),
            Err(RecvTimeoutError::Timeout) => {
                let mut guard = lock(&state);
                if matches!(*guard, CallState::Done) {
                    drop(guard);
                    return receiver.try_recv().map_err(|_| RunRefusal::WorkerLost);
                }
                *guard = CallState::Abandoned;
                self.stuck.fetch_add(1, Ordering::SeqCst);
                Err(RunRefusal::TimedOut)
            }
        }
    }
}

fn refusal_error(refusal: RunRefusal) -> SecurityError {
    match refusal {
        RunRefusal::Busy | RunRefusal::TimedOut => {
            SecurityError::KeyringLocked(KeyringLockedReason::CallTimedOut)
        }
        RunRefusal::WorkerLost => SecurityError::Keyring(WORKER_LOST.to_owned()),
    }
}

/// 开一个系统钥匙串条目并对它做一件事。
///
/// 外层错误是「这次没去碰钥匙串或没等到结果」（只有 Linux 会有）；内层是 `keyring` 库
/// 自己的结果，调用方照旧按 `NoEntry` 等分辨。
#[cfg(target_os = "linux")]
pub(crate) fn with_system_entry<T, F>(
    service: &str,
    key: &str,
    op: F,
) -> Result<keyring::Result<T>, SecurityError>
where
    T: Send + 'static,
    F: FnOnce(&keyring::Entry) -> keyring::Result<T> + Send + 'static,
{
    super::availability::ensure_usable()?;
    let (service, key) = (service.to_owned(), key.to_owned());
    SYSTEM_KEYRING_RUNNER
        .run(move || keyring::Entry::new(&service, &key).and_then(|entry| op(&entry)))
        .map_err(refusal_error)
}

/// Windows、macOS：照旧在当前线程直接开条目。
#[cfg(not(target_os = "linux"))]
pub(crate) fn with_system_entry<T, F>(
    service: &str,
    key: &str,
    op: F,
) -> Result<keyring::Result<T>, SecurityError>
where
    T: Send + 'static,
    F: FnOnce(&keyring::Entry) -> keyring::Result<T> + Send + 'static,
{
    Ok(keyring::Entry::new(service, key).and_then(|entry| op(&entry)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    const SHORT: Duration = Duration::from_millis(200);
    const SETTLE: Duration = Duration::from_secs(5);

    fn wait_until_idle(runner: &BoundedRunner) {
        let deadline = Instant::now() + SETTLE;
        while runner.stuck_calls() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn fast_call_returns_its_value() {
        static RUNNER: BoundedRunner = BoundedRunner::new(SHORT, 1);
        assert_eq!(RUNNER.run(|| 7), Ok(7));
        assert_eq!(RUNNER.stuck_calls(), 0);
    }

    #[test]
    fn slow_call_times_out_then_blocks_new_calls_until_it_returns() {
        static RUNNER: BoundedRunner = BoundedRunner::new(SHORT, 1);
        let (release, wait) = mpsc::channel::<()>();
        let slow = RUNNER.run(move || {
            let _ = wait.recv();
            1
        });
        assert_eq!(slow, Err(RunRefusal::TimedOut));
        assert_eq!(RUNNER.stuck_calls(), 1);
        assert_eq!(RUNNER.run(|| 2), Err(RunRefusal::Busy));
        release.send(()).expect("worker still waiting");
        wait_until_idle(&RUNNER);
        assert_eq!(RUNNER.stuck_calls(), 0);
        assert_eq!(RUNNER.run(|| 3), Ok(3));
    }

    #[test]
    fn panicking_call_reports_worker_lost() {
        static RUNNER: BoundedRunner = BoundedRunner::new(SETTLE, 1);
        let outcome: Result<u8, _> = RUNNER.run(|| panic!("injected keyring panic"));
        assert_eq!(outcome, Err(RunRefusal::WorkerLost));
        assert_eq!(RUNNER.stuck_calls(), 0);
    }

    #[test]
    fn refusals_map_to_keyring_errors() {
        for refusal in [RunRefusal::Busy, RunRefusal::TimedOut] {
            assert_eq!(refusal_error(refusal).keyring_reason(), Some("call_timed_out"));
        }
        assert!(matches!(refusal_error(RunRefusal::WorkerLost), SecurityError::Keyring(_)));
    }
}
