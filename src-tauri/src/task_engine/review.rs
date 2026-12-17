//! 人工审核（`human_review` 节点）的待审表。
//!
//! 不走确认卡（`confirm_cards` 是对话一轮里的提问卡，生命周期跟着对话轮走）：宿主引擎自己登记待审项，
//! 推 `task_review_pending`（终端桥），等 `task.review.decide` 作答。最多等
//! [`HUMAN_REVIEW_TIMEOUT_SECS`](super::constants::HUMAN_REVIEW_TIMEOUT_SECS)，超时节点失败
//! （`TASK_ENGINE_REVIEW_TIMEOUT`）。运行被取消、节点 future 被丢弃时待审项随之摘掉（[`Waiting`]）。
//!
//! 图形版前端引擎自己的人工审核（`humanReview.ts`）不经过这里。定时任务的定义校验不允许
//! `human_review`，所以这里只会在手动运行（终端 `task.run` 等）里出现。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::oneshot;

/// 一条待审项（也是 `task_review_pending` 推送与 `task.review.list` 应答里的一项）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct PendingReview {
    pub task_id: String,
    pub run_id: String,
    /// 带子图作用域的完整节点 id（同运行记录里的 `nodeId`）。
    pub node_id: String,
    /// 节点配置里写给审核人的说明（可空）。
    pub instruction: String,
    /// 等到什么时候（RFC3339）；过了节点失败。
    pub expires_at: String,
}

/// 审核结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Verdict {
    Approved,
    Rejected,
    TimedOut,
}

struct Slot {
    review: PendingReview,
    reply: oneshot::Sender<bool>,
}

/// `(run_id, node_id)`。
type Key = (String, String);

static PENDING: LazyLock<Mutex<HashMap<Key, Slot>>> = LazyLock::new(Default::default);

fn table() -> MutexGuard<'static, HashMap<Key, Slot>> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// 等待方离场（作答、超时、取消、future 被丢）时摘掉自己的待审项。
struct Waiting(Key);

impl Drop for Waiting {
    fn drop(&mut self) {
        table().remove(&self.0);
    }
}

/// 登记一条待审项并等作答，最多等 `limit`。登记后推一次 `task_review_pending`。
pub(crate) async fn wait(review: PendingReview, limit: Duration) -> Verdict {
    let key = (review.run_id.clone(), review.node_id.clone());
    let (reply, answer) = oneshot::channel();
    table().insert(
        key.clone(),
        Slot {
            review: review.clone(),
            reply,
        },
    );
    let _waiting = Waiting(key);
    crate::tui_bridge::notify_task_review_pending(&review);
    match tokio::time::timeout(limit, answer).await {
        Ok(Ok(true)) => Verdict::Approved,
        // 发送端没作答就没了（同一键被顶掉）按驳回处理，不让节点卡到超时。
        Ok(Ok(false)) | Ok(Err(_)) => Verdict::Rejected,
        Err(_) => Verdict::TimedOut,
    }
}

/// 作答：在等就交给等待方并返回 `true`；不在等（已作答、超时、运行已结束）返回 `false`。
pub(crate) fn decide(run_id: &str, node_id: &str, approved: bool) -> bool {
    let slot = table().remove(&(run_id.to_string(), node_id.to_string()));
    slot.is_some_and(|slot| slot.reply.send(approved).is_ok())
}

/// 本进程里在等的待审项（按到期时间）。
pub(crate) fn pending() -> Vec<PendingReview> {
    let mut list: Vec<PendingReview> = table().values().map(|slot| slot.review.clone()).collect();
    list.sort_by(|a, b| a.expires_at.cmp(&b.expires_at));
    list
}

#[cfg(test)]
#[path = "review_tests.rs"]
mod tests;
