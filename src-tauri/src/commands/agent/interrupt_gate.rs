//! 中断记录按对话串行落库。
//!
//! 下一轮 `start` 要读到上一轮的结局才能决定下发什么：插入消息时上一轮的原因是
//! `user_insert`，若读到还没收尾的 `running` 行，会被当成 `app_exit` 下发，连续中断计数
//! 也随之错位。以前靠"收尾记录写完才注销流"保证，代价是写库撞锁时注销被推迟（最坏约
//! 3 × `busy_timeout`），新消息撞上"上一轮还没结束"，同步写库还占住 async 工作线程。
//!
//! 现在由对话级门禁保证同一顺序：收尾先拿门禁、再注销流，写库在阻塞线程里做完（落库或
//! 重试用尽）才放门禁；下一轮 `start` 先拿同一把门禁，再在阻塞线程里读上一轮结局、登记本轮。

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};

use tokio::sync::{watch, Mutex as AsyncMutex, OwnedMutexGuard};

use crate::storage::db::turn_interrupt::InterruptRecord;

use super::interrupt::{now_ms, TurnTracker};

type Gate = AsyncMutex<()>;

fn gates() -> &'static Mutex<HashMap<String, Weak<Gate>>> {
    static GATES: OnceLock<Mutex<HashMap<String, Weak<Gate>>>> = OnceLock::new();
    GATES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 取对话的门禁。没人持有时条目自然失效；新建门禁时顺手清掉失效条目，表不会无界增长。
fn gate_for(thread_id: &str) -> Arc<Gate> {
    let mut gates = gates().lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(gate) = gates.get(thread_id).and_then(Weak::upgrade) {
        return gate;
    }
    gates.retain(|_, gate| gate.strong_count() > 0);
    let gate = Arc::new(Gate::new(()));
    gates.insert(thread_id.to_string(), Arc::downgrade(&gate));
    gate
}

async fn lock_thread(thread_id: &str) -> OwnedMutexGuard<()> {
    gate_for(thread_id).lock_owned().await
}

/// 等这条对话正在落库的收尾记录写完（拿一下门禁就放）。定时运行结算 succeeded 前调用，
/// 好读到这一轮是不是被用户停掉的；收尾还没开始时立即返回，不等这一轮结束。
pub(crate) async fn wait_turn_record(thread_id: &str) {
    drop(lock_thread(thread_id).await);
}

impl TurnTracker {
    /// [`TurnTracker::start`] 的异步版：等上一轮收尾记录落库后，在阻塞线程里读写。
    pub(crate) async fn start_serialized(
        user_root: PathBuf,
        thread_id: &str,
        turn_id: &str,
        stream_id: &str,
        history_tail_turn_id: Option<&str>,
    ) -> (Self, Option<InterruptRecord>) {
        let gate = lock_thread(thread_id).await;
        let (thread, turn, stream) = (
            thread_id.to_string(),
            turn_id.to_string(),
            stream_id.to_string(),
        );
        let tail = history_tail_turn_id.map(str::to_string);
        let task = tokio::task::spawn_blocking(move || {
            let started = Self::start(&user_root, &thread, &turn, &stream, tail.as_deref());
            drop(gate);
            started
        });
        match task.await {
            Ok(started) => started,
            Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
            // 运行时正在退出：本轮不留记录，与开库失败同样处理。
            Err(_) => (Self::offline(thread_id, turn_id, stream_id), None),
        }
    }

    /// 收尾：先拿门禁，再执行 `release`（注销流），写库交给阻塞线程，落库或重试用尽后
    /// 先发 `completion`（重置存储、切换账号据此确认没有写库还在进行），再放门禁。
    pub(crate) async fn finish_then_release(
        self,
        host_aborted: bool,
        error: Option<String>,
        release: impl Future<Output = ()>,
        completion: watch::Sender<bool>,
    ) {
        let gate = lock_thread(&self.thread_id).await;
        tokio::task::spawn_blocking(move || {
            self.finish(host_aborted, error.as_deref());
            let _ = completion.send(true);
            drop(gate);
        });
        release.await;
    }

    fn offline(thread_id: &str, turn_id: &str, stream_id: &str) -> Self {
        Self {
            conn: None,
            thread_id: thread_id.to_string(),
            turn_id: turn_id.to_string(),
            stream_id: stream_id.to_string(),
            record: InterruptRecord {
                at_ms: now_ms(),
                ..InterruptRecord::default()
            },
            open_tools: Vec::new(),
            thinking: false,
            outcome: None,
            sidecar_aborted: false,
            completed: false,
        }
    }
}

#[cfg(test)]
#[path = "interrupt_gate_tests.rs"]
mod tests;
