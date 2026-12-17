//! SSE 帧的逐行解析：攒齐一个事件的 `event:` / `id:` / `data:` 行，空行时交出负载
//! （从 `transport.rs` 拆出，逻辑未变）。

use serde_json::Value;

use super::{event_payload, parse_text_payload, MAX_EVENT_BYTES};

#[derive(Default)]
pub(super) struct SseEvent {
    event_type: Option<String>,
    id: Option<String>,
    data: Vec<String>,
}

impl SseEvent {
    pub(super) fn consume_line(&mut self, line: &[u8]) -> Result<(), String> {
        let line = std::str::from_utf8(line).map_err(|_| "PLUGIN_EVENT_SSE_INVALID".to_owned())?;
        if line.starts_with(':') {
            return Ok(());
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.event_type = Some(value.to_owned()),
            "id" if !value.contains('\0') => self.id = Some(value.to_owned()),
            "data" => {
                if self.data.iter().map(String::len).sum::<usize>() + value.len() > MAX_EVENT_BYTES
                {
                    return Err("PLUGIN_EVENT_PAYLOAD_TOO_LARGE".to_owned());
                }
                self.data.push(value.to_owned());
            }
            _ => {}
        }
        Ok(())
    }

    /// 负载的 `id` 只取这条事件自己带的 `id:` 行，取完即清空：不带 id 的事件若沿用上一条的 id，
    /// 收件箱会按 id 把它当重复丢掉。重连用的 Last-Event-ID 由调用方自己保留上一个非空 id。
    pub(super) fn take_payload(&mut self) -> Option<Value> {
        if self.data.is_empty() {
            self.event_type = None;
            self.id = None;
            return None;
        }
        let data = self.data.join("\n");
        let payload = event_payload(
            self.event_type.as_deref().unwrap_or("message"),
            self.id.take(),
            parse_text_payload(&data),
        );
        self.event_type = None;
        self.data.clear();
        Some(payload)
    }
}

#[cfg(test)]
#[path = "sse_id_tests.rs"]
mod sse_id_tests;
