//! 后台子代理结论的唤醒轮（照 `channel/background_wake.rs`，复用它的快照解析与认领解析，不复用渠道写段）。
//!
//! 对话一空闲（`agent_thread_idle`）且宿主是认领者时 [`arm`] 一个观察者，按游标长轮询 sidecar：
//! 有结论待送达就交给投递环（[`super::kick_subagent`]）；子代理都结束且没有待送达、连续出错
//! [`MAX_POLL_FAILURES`] 次或盯满 [`WATCH_LIMIT`] 就收手。认领只是租约：唤醒正文落库（起轮成功）
//! 后立刻结算送达，没起成就释放，结论不会丢。轮链上限与其它来源共用（[`super::claimer`]）。

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use super::claimer::Lease;
use super::sources::LOG_TARGET;
use super::turn::{begin, Begun, Flow};
use crate::channel::background_wake::{Claimed, Step, WorkerProgress};
use crate::commands::agent::request::SystemOrigin;
use crate::commands::agent::workers::{
    claim_background_workers, poll_background_workers, settle_background_workers,
};
use crate::tui_bridge::{DeliverySource, DeliverySpec};

const WATCH_LIMIT: Duration = Duration::from_secs(30 * 60);
/// sidecar 长轮询单次最多挂 25s。
const POLL_WAIT_MS: u32 = 25_000;
const MAX_POLL_FAILURES: u32 = 3;
const POLL_RETRY_DELAY: Duration = Duration::from_secs(5);
const ORIGIN_SUBAGENT_RESULTS: &str = "subagent_results";

/// 正在被观察的对话。
static WATCHING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// 开始盯这条对话的后台子代理；已在盯时什么都不做。
pub(super) fn arm(thread_id: &str) {
    let fresh = WATCHING
        .lock()
        .map(|mut watching| watching.insert(thread_id.to_owned()))
        .unwrap_or(false);
    if !fresh {
        return;
    }
    let thread_id = thread_id.to_owned();
    crate::runtime::spawn_background(async move {
        let ready = watch(&thread_id).await;
        if let Ok(mut watching) = WATCHING.lock() {
            watching.remove(&thread_id);
        }
        if ready {
            super::kick_subagent(&thread_id);
        }
    });
}

/// 盯到有结论待送达返回 `true`。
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
                    tracing::warn!(target: LOG_TARGET, error = %error.message, "host background watch gave up");
                    return false;
                }
                tokio::time::sleep(POLL_RETRY_DELAY).await;
            }
        }
    }
    tracing::warn!(target: LOG_TARGET, "host background watch timed out");
    false
}

/// 认领、起唤醒轮、结算。
pub(super) async fn deliver(lease: &Lease) -> Flow {
    let state = crate::host::app_state();
    let thread_id = lease.thread_id().to_owned();
    let claimed = match claim_background_workers(state, &thread_id).await {
        Ok(response) => Claimed::from_response(&response),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, error = %error.message, "host background claim failed");
            None
        }
    };
    let Some(claimed) = claimed else {
        return Flow::Nothing;
    };
    let spec = DeliverySpec {
        thread_id: thread_id.clone(),
        source: DeliverySource::Subagent,
        run_id: None,
        text: claimed.content.clone(),
        display: claimed.content,
        metadata: Some(json!({ "systemOrigin": ORIGIN_SUBAGENT_RESULTS })),
        configure: Box::new(|request| request.system_origin = Some(SystemOrigin::SubagentResults)),
    };
    let begun = begin(lease, spec).await;
    // 起成即用户段已落库：必须在这一轮开跑前后尽快结算（同渠道版 `WakeTurn::persist`）。
    let delivered = matches!(begun, Begun::Started(_));
    let settled = settle_background_workers(state, &thread_id, &claimed.claim_id, delivered).await;
    if let Err(error) = settled {
        tracing::warn!(target: LOG_TARGET, error = %error.message, "host background settle failed");
    }
    begun.into_flow()
}
