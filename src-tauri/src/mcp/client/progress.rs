//! 调用进度（§8.6）：`notifications/progress` 按 progressToken 找到进行中的调用，记下最新一条。
//!
//! 连接与回调共享一张 token → 槽位表；调用开始时登记、结束（含被中止）时摘除。槽位同时挂在
//! 服务的 `call_id` 表上，sidecar 经 `/secure/mcp/progress` 轮询取走（只保留最新一条，按 `seq` 判新旧）。
//! 进度只给工具卡看：不进审计、不进模型上下文。

use super::super::constants::PROGRESS_MESSAGE_MAX_CHARS;
use super::super::text_clean::{single_line, truncate_chars};
use rmcp::model::{ProgressNotificationParam, ProgressToken};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// 宿主 → sidecar 的一条进度（`/secure/mcp/progress` 的 `update`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProgressUpdate {
    /// 本次调用内从 1 递增；sidecar 据此判断有没有新进度。
    pub seq: u64,
    pub progress: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<f64>,
    /// 服务器自报文本：去控制字符、单行化、截到 [`PROGRESS_MESSAGE_MAX_CHARS`]。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Default)]
pub struct ProgressState {
    seq: u64,
    latest: Option<ProgressUpdate>,
}

impl ProgressState {
    /// 记一条进度；`progress` 不是有限数时丢弃（前端也会丢）。
    pub fn record(&mut self, progress: f64, total: Option<f64>, message: Option<&str>) {
        if !progress.is_finite() {
            return;
        }
        self.seq += 1;
        self.latest = Some(ProgressUpdate {
            seq: self.seq,
            progress,
            total: total.filter(|t| t.is_finite()),
            message: message
                .map(|m| truncate_chars(&single_line(m), PROGRESS_MESSAGE_MAX_CHARS))
                .filter(|m| !m.is_empty()),
        });
    }

    /// 比 `after_seq` 新的最新一条。
    pub fn newer_than(&self, after_seq: u64) -> Option<ProgressUpdate> {
        self.latest.clone().filter(|update| update.seq > after_seq)
    }
}

pub type ProgressSlot = Arc<Mutex<ProgressState>>;

/// 一条连接上进行中调用的 progressToken → 槽位。
#[derive(Clone, Default)]
pub struct ProgressRoutes(Arc<Mutex<HashMap<ProgressToken, ProgressSlot>>>);

impl ProgressRoutes {
    pub fn register(&self, token: ProgressToken, slot: ProgressSlot) {
        self.lock().insert(token, slot);
    }

    pub fn unregister(&self, token: &ProgressToken) {
        self.lock().remove(token);
    }

    /// 未登记的 token（调用已结束、或服务器乱发）直接忽略。
    pub fn deliver(&self, params: &ProgressNotificationParam) {
        let Some(slot) = self.lock().get(&params.progress_token).cloned() else {
            return;
        };
        slot.lock().expect("mcp progress slot poisoned").record(
            params.progress,
            params.total,
            params.message.as_deref(),
        );
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<ProgressToken, ProgressSlot>> {
        self.0.lock().expect("mcp progress routes poisoned")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rmcp::model::NumberOrString;

    fn token(n: i64) -> ProgressToken {
        ProgressToken(NumberOrString::Number(n))
    }

    #[test]
    fn records_latest_with_increasing_seq_and_clean_message() {
        let mut state = ProgressState::default();
        assert_eq!(state.newer_than(0), None);
        state.record(1.0, Some(10.0), Some(" a\u{200B}\n b "));
        state.record(2.0, None, Some(&"x".repeat(PROGRESS_MESSAGE_MAX_CHARS * 2)));
        let latest = state.newer_than(0).expect("latest");
        assert_eq!((latest.seq, latest.progress, latest.total), (2, 2.0, None));
        let message = latest.message.expect("message");
        assert_eq!(message.chars().count(), PROGRESS_MESSAGE_MAX_CHARS);
        assert_eq!(state.newer_than(2), None);
        let mut cleaned = ProgressState::default();
        cleaned.record(1.0, Some(f64::INFINITY), Some(" a\u{200B}\n b "));
        let first = cleaned.newer_than(0).expect("first");
        assert_eq!((first.message.as_deref(), first.total), (Some("a b"), None));
    }

    #[test]
    fn non_finite_progress_and_blank_message_are_dropped() {
        let mut state = ProgressState::default();
        state.record(f64::NAN, None, None);
        assert_eq!(state.newer_than(0), None);
        state.record(3.0, None, Some(" \u{0007} "));
        assert_eq!(state.newer_than(0).expect("update").message, None);
    }

    #[test]
    fn routes_deliver_only_to_registered_tokens() {
        let routes = ProgressRoutes::default();
        let slot = ProgressSlot::default();
        routes.register(token(1), slot.clone());
        routes.deliver(&ProgressNotificationParam::new(token(2), 5.0));
        assert_eq!(slot.lock().unwrap().newer_than(0), None);
        routes.deliver(&ProgressNotificationParam::new(token(1), 5.0));
        assert_eq!(slot.lock().unwrap().newer_than(0).unwrap().progress, 5.0);
        routes.unregister(&token(1));
        routes.deliver(&ProgressNotificationParam::new(token(1), 6.0));
        assert_eq!(slot.lock().unwrap().newer_than(0).unwrap().seq, 1);
    }

    #[test]
    fn update_serializes_without_empty_optionals() {
        let mut state = ProgressState::default();
        state.record(1.0, None, None);
        let json = serde_json::to_value(state.newer_than(0).unwrap()).unwrap();
        assert_eq!(json, serde_json::json!({"seq": 1, "progress": 1.0}));
    }
}
