//! 按 `stream_id` 把推送分给各轮。`stream` 帧可能比 `turn.send` 的应答先到（GUI 壳协议 §3）：
//! 等应答时 [`super::client::Pump::call`] 把它们按到达顺序存进待办，调用方先登记好 `stream_id` 再取待办，
//! 所以不会丢。认不出的 `stream_id`（别的连接起的轮次）一律忽略。

use serde_json::Value;

use crate::protocol::events;

const STREAM_ID_FIELD: &str = "stream_id";

/// 一轮里的一件事：一帧，或结束。
#[derive(Clone, Debug, PartialEq)]
pub enum TurnEvent {
    Frame(Value),
    End(Value),
}

impl TurnEvent {
    /// 宿主推送 → `(stream_id, 事件)`；不是 `stream` / `turn_end` 时 `None`。
    pub fn parse(name: &str, data: &Value) -> Option<(String, Self)> {
        let event = match name {
            events::STREAM => Self::Frame(data.clone()),
            events::TURN_END => Self::End(data.clone()),
            _ => return None,
        };
        let stream_id = data
            .get(STREAM_ID_FIELD)
            .and_then(Value::as_str)
            .unwrap_or_default();
        Some((stream_id.to_owned(), event))
    }
}
