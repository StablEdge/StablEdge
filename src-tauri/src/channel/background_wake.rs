//! 渠道对话的后台子代理唤醒。
//!
//! 渠道轮次没有前端会话替它接后台结论，每一轮结束后由宿主 [`arm`] 一个观察者，按游标
//! 长轮询 sidecar；有结论待送达时把唤醒任务排进渠道的串行队列，轮到它时才认领并跑一轮
//! （`runner::turn::handle_wake`）。认领只是租约：唤醒正文落库后立刻结算（[`WakeTurn::persist`]），
//! 落库失败就释放，结论不会因为认领后没发出去而丢掉。
//!
//! 边界：
//!
//! * 每条对话最多一个观察者，重复 arm 只更新要重放的任务。
//! * 单次观察最长 [`WATCH_LIMIT`]，超时后结论只留在桌面端。
//! * 唤醒轮本身又派出子代理时会链式再唤醒，最多 [`MAX_CHAINED_WAKES`] 次，防止无人值守时
//!   自己反复唤醒自己。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use super::config::RemotePermission;
use super::generated_inbound::ChannelInboundEvent;
use super::peer_route::PeerRoute;
use super::runner::OrderedJob;
use crate::commands::agent::request::SystemOrigin;
use crate::commands::agent::workers::{
    claim_background_workers, poll_background_workers, settle_background_workers,
};
use crate::commands::error::SerializableError;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::state::AppState;

const WATCH_LIMIT: Duration = Duration::from_secs(30 * 60);
const MAX_CHAINED_WAKES: u32 = 8;
/// sidecar 长轮询单次最多挂 25s。
const POLL_WAIT_MS: u32 = 25_000;
const MAX_POLL_FAILURES: u32 = 3;
const POLL_RETRY_DELAY: Duration = Duration::from_secs(5);

/// 等后台结论时要记住的东西：唤醒时按它重放一轮，回复发回原来的对话。
#[derive(Clone)]
pub(super) struct WakeJob {
    pub thread_id: String,
    pub event: ChannelInboundEvent,
    pub route: PeerRoute,
    pub model_key: Option<String>,
    pub permission: RemotePermission,
    /// 0 表示对面消息直接触发的那一轮，每链式唤醒一次加一。
    pub depth: u32,
}

impl WakeJob {
    /// 唤醒这一轮用的入站事件：输入态（typing）与回复仍挂在原消息上，但 `event_id` 要换成
    /// 新的，免得被当成重复消息去重。
    pub(super) fn wake_event(&self) -> ChannelInboundEvent {
        ChannelInboundEvent {
            event_id: format!("{}:wake:{}", self.event.event_id, self.depth),
            ..self.event.clone()
        }
    }

    fn next(self) -> Self {
        Self {
            depth: self.depth + 1,
            ..self
        }
    }
}

/// 正在被观察的对话及其待重放的唤醒任务。
static WATCHERS: LazyLock<Mutex<HashMap<String, WakeJob>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 一轮结束后开始盯这条对话的后台子代理；已在盯时只更新待重放的任务。
pub(super) fn arm(queue: tokio::sync::mpsc::WeakUnboundedSender<OrderedJob>, job: WakeJob) {
    if job.depth >= MAX_CHAINED_WAKES {
        tracing::info!(
            depth = job.depth,
            "channel background wake chain reached its limit"
        );
        return;
    }
    let thread_id = job.thread_id.clone();
    let Ok(mut watchers) = WATCHERS.lock() else {
        return;
    };
    if watchers.insert(thread_id.clone(), job).is_some() {
        return;
    }
    drop(watchers);
    crate::runtime::spawn_background(async move {
        let ready = watch(&thread_id).await;
        let job = WATCHERS
            .lock()
            .ok()
            .and_then(|mut watchers| watchers.remove(&thread_id));
        if !ready {
            return;
        }
        if let (Some(job), Some(queue)) = (job, queue.upgrade()) {
            let _ = queue.send(OrderedJob::Wake(Box::new(job.next())));
        }
    });
}

/// 盯到有结论待送达返回 `true`；子代理都结束且没有待送达、连续出错或超时返回 `false`。
async fn watch(thread_id: &str) -> bool {
    let state = crate::host::app_state();
    let deadline = Instant::now() + WATCH_LIMIT;
    let mut cursor = 0;
    let mut failures = 0;
    while Instant::now() < deadline {
        match poll_background_workers(state, thread_id, cursor, POLL_WAIT_MS).await {
            Ok(snapshot) => {
                failures = 0;
                let progress = WorkerProgress::from_snapshot(&snapshot);
                cursor = progress.cursor;
                match progress.next_step() {
                    Step::Wake => return true,
                    Step::Idle => return false,
                    Step::Wait => {}
                }
            }
            Err(error) => {
                failures += 1;
                if failures >= MAX_POLL_FAILURES {
                    tracing::warn!(error = %error.message, "channel background watch gave up");
                    return false;
                }
                tokio::time::sleep(POLL_RETRY_DELAY).await;
            }
        }
    }
    tracing::warn!("channel background watch timed out; results stay on the desktop");
    false
}

/// 认领这条对话做完、还没送达的后台结论；没有可认领的或认领失败时返回 `None`。
pub(super) async fn claim(state: &AppState, thread_id: &str) -> Option<Claimed> {
    match claim_background_workers(state, thread_id).await {
        Ok(response) => Claimed::from_response(&response),
        Err(error) => {
            tracing::warn!(error = %error.message, "channel background claim failed");
            None
        }
    }
}

/// 一次认领：唤醒正文和结算要用的认领号（纯终端宿主的投递环 `host::delivery::subagent` 也用）。
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Claimed {
    pub content: String,
    pub claim_id: String,
}

impl Claimed {
    pub(crate) fn from_response(response: &serde_json::Value) -> Option<Self> {
        let field = |key: &str| {
            response
                .get(key)
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        };
        Some(Self {
            content: field("content")?,
            claim_id: field("claim_id")?,
        })
    }

    pub(super) fn turn(&self, depth: u32) -> WakeTurn<'_> {
        WakeTurn {
            depth,
            claim_id: Some(&self.claim_id),
        }
    }
}

/// 一轮渠道对话里与后台唤醒相关的部分：链深度，以及唤醒轮才有的认领号。
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct WakeTurn<'a> {
    pub depth: u32,
    claim_id: Option<&'a str>,
}

impl WakeTurn<'_> {
    /// 唤醒轮的正文是系统生成的结论送达，不是对面说的话。
    pub(super) fn system_origin(&self) -> Option<SystemOrigin> {
        self.claim_id.map(|_| SystemOrigin::SubagentResults)
    }

    /// 把这一轮的入站正文落库；唤醒轮落库后立刻结算认领，落库成功才算送达，失败就释放。
    ///
    /// 必须在这一轮开跑前结算：轮内送达点只跳过租约内的结论，拖到轮后结算可能让租约过期、
    /// 同一份结论被这一轮再送一次。
    pub(super) async fn persist(
        &self,
        state: &AppState,
        threads: &ChannelThreads<'_>,
        thread_id: &str,
        text: &str,
    ) -> Result<(), SerializableError> {
        let persisted = threads.append_inbound(thread_id, text).await;
        if let Some(claim_id) = self.claim_id {
            let delivered = persisted.is_ok();
            if let Err(error) =
                settle_background_workers(state, thread_id, claim_id, delivered).await
            {
                tracing::warn!(error = %error.message, "channel background settle failed");
            }
        }
        persisted
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Wake,
    Wait,
    Idle,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WorkerProgress {
    pub(crate) cursor: u64,
    running: usize,
    undelivered: u64,
}

impl WorkerProgress {
    pub(crate) fn from_snapshot(snapshot: &serde_json::Value) -> Self {
        Self {
            cursor: snapshot
                .get("cursor")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(0),
            running: snapshot
                .get("running")
                .and_then(serde_json::Value::as_array)
                .map_or(0, Vec::len),
            undelivered: snapshot
                .get("undelivered")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(0),
        }
    }

    pub(crate) fn next_step(&self) -> Step {
        if self.undelivered > 0 {
            Step::Wake
        } else if self.running > 0 {
            Step::Wait
        } else {
            Step::Idle
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::generated_inbound::ChannelProvider as InboundProvider;
    use crate::channel::generated_outbound::ChannelProvider as OutboundProvider;

    fn job(depth: u32) -> WakeJob {
        WakeJob {
            thread_id: "channel-lark-abc".into(),
            event: ChannelInboundEvent {
                schema_version: 1,
                event_id: "lark:om_1".into(),
                provider: InboundProvider::Lark,
                account_id: "acct".into(),
                peer: serde_json::json!({"id": "peer"}),
                sender: serde_json::json!({}),
                message: serde_json::json!({}),
                reply_target: serde_json::json!({"message_id": "om_1"}),
                received_at: 0,
            },
            route: PeerRoute {
                provider: OutboundProvider::Lark,
                account_id: "acct".into(),
                peer: serde_json::json!({"id": "peer"}),
                reply_target: serde_json::json!({"message_id": "om_1"}),
            },
            model_key: Some("model-a".into()),
            permission: RemotePermission::default(),
            depth,
        }
    }

    #[test]
    fn finished_results_wake_even_while_others_still_run() {
        let snapshot = serde_json::json!({
            "cursor": 7,
            "running": [{"worker_id": "w2"}],
            "undelivered": 1,
        });
        let progress = WorkerProgress::from_snapshot(&snapshot);

        assert_eq!(progress.cursor, 7);
        assert_eq!(progress.next_step(), Step::Wake);
    }

    #[test]
    fn running_workers_keep_the_watch_alive_and_none_end_it() {
        let running = serde_json::json!({"cursor": 1, "running": [{}], "undelivered": 0});
        let idle = serde_json::json!({"cursor": 1, "running": [], "undelivered": 0});

        assert_eq!(
            WorkerProgress::from_snapshot(&running).next_step(),
            Step::Wait
        );
        assert_eq!(WorkerProgress::from_snapshot(&idle).next_step(), Step::Idle);
        assert_eq!(
            WorkerProgress::from_snapshot(&serde_json::Value::Null).next_step(),
            Step::Idle
        );
    }

    #[test]
    fn each_wake_gets_its_own_event_id_but_keeps_the_reply_target() {
        let first = job(0).next();
        let second = first.clone().next();

        assert_eq!(first.wake_event().event_id, "lark:om_1:wake:1");
        assert_eq!(second.wake_event().event_id, "lark:om_1:wake:2");
        assert_eq!(first.wake_event().reply_target, first.event.reply_target);
        assert_eq!(second.event.event_id, "lark:om_1");
    }

    #[test]
    fn claim_needs_both_content_and_claim_id() {
        let claimed = Claimed::from_response(&serde_json::json!({
            "claim_id": "c1",
            "content": " 结论 ",
            "results": [{}],
        }))
        .expect("claimed");
        let empty = serde_json::json!({"claim_id": "", "content": "", "results": []});

        assert_eq!(claimed.content, "结论");
        assert_eq!(Claimed::from_response(&empty), None);
        assert_eq!(
            Claimed::from_response(&serde_json::json!({"content": "x"})),
            None
        );
    }

    #[test]
    fn only_wake_turns_are_system_origin() {
        let claimed =
            Claimed::from_response(&serde_json::json!({"claim_id": "c1", "content": "x"}))
                .expect("claimed");

        assert_eq!(WakeTurn::default().system_origin(), None);
        assert_eq!(
            claimed.turn(2).system_origin(),
            Some(SystemOrigin::SubagentResults)
        );
        assert_eq!(claimed.turn(2).depth, 2);
    }
}
