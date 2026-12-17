//! 任务人工审核的桥方法与推送：`task.review.list` 看待审项、`task.review.decide` 作答，
//! `task_review_pending` 广播新的待审项。
//!
//! 只做包装：待审表、等待与超时都在 `crate::task_engine::review`。方法名、事件名、能力串在
//! `protocol::task_review`。

use serde_json::{json, Value};

use super::broadcast;
use super::protocol::task_review::{events, fields, methods};
use super::protocol::{required_str, BridgeError, BridgeResult};
use super::text;
use crate::task_engine::review::{self, PendingReview};

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    method == methods::TASK_REVIEW_LIST || method == methods::TASK_REVIEW_DECIDE
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    if method == methods::TASK_REVIEW_LIST {
        return Ok(json!({ fields::REVIEWS: review::pending() }));
    }
    let run_id = required_str(params, fields::RUN_ID)?;
    let node_id = required_str(params, fields::NODE_ID)?;
    let approved = required_bool(params, fields::APPROVED)?;
    let resolved = review::decide(run_id, node_id, approved);
    Ok(json!({ fields::RESOLVED: resolved }))
}

fn required_bool(params: &Value, name: &str) -> Result<bool, BridgeError> {
    params.get(name).and_then(Value::as_bool).ok_or_else(|| {
        text::localized(
            super::protocol::codes::BAD_REQUEST,
            super::mode::keys::BAD_PARAM,
            &[("name", name)],
        )
    })
}

/// 广播一条 `task_review_pending`；返回收到的连接数。
pub(crate) fn notify_task_review_pending(review: &PendingReview) -> usize {
    let data = serde_json::to_value(review).unwrap_or_default();
    broadcast::publish(events::TASK_REVIEW_PENDING, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn decide_needs_all_params_and_reports_unknown_reviews() {
        let missing = dispatch(methods::TASK_REVIEW_DECIDE, &json!({"run_id": "r"})).await;
        assert!(missing.is_err());
        let unknown = dispatch(
            methods::TASK_REVIEW_DECIDE,
            &json!({"run_id": "r-none", "node_id": "n", "approved": true}),
        )
        .await
        .expect("unknown review is not an error");
        assert_eq!(unknown[fields::RESOLVED], false);
        let listed = dispatch(methods::TASK_REVIEW_LIST, &json!({}))
            .await
            .expect("list");
        assert!(listed[fields::REVIEWS].is_array());
    }

    #[test]
    fn pending_notice_carries_the_review() {
        let mut rx = broadcast::subscribe();
        let review = PendingReview {
            task_id: "t".into(),
            run_id: "r-notice".into(),
            node_id: "h".into(),
            instruction: String::new(),
            expires_at: "2026-12-01T08:00:00+00:00".into(),
        };
        assert!(notify_task_review_pending(&review) >= 1);
        loop {
            let line = rx.try_recv().expect("notice delivered");
            let parsed: Value = serde_json::from_str(&line).unwrap();
            if parsed["event"] == events::TASK_REVIEW_PENDING
                && parsed["data"]["run_id"] == "r-notice"
            {
                assert_eq!(parsed["data"]["node_id"], "h");
                assert_eq!(parsed["data"]["expires_at"], "2026-12-01T08:00:00+00:00");
                break;
            }
        }
    }
}
