//! 每个服务器的连接事件表（日志页「连接事件」），内存保留最近 [`LOG_EVENTS_MAX`] 条。

use super::super::constants::LOG_EVENTS_MAX;
use super::super::constants_approval::{
    LOG_EVENT_CATALOG, LOG_EVENT_FAILED, LOG_EVENT_SERVER_LOG, LOG_EVENT_STARTED,
    LOG_EVENT_STOPPED, LOG_EVENT_TRANSPORT,
};
use super::super::types::McpLogEvent;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
pub struct EventLog {
    inner: Arc<Mutex<VecDeque<McpLogEvent>>>,
}

impl EventLog {
    pub fn new() -> Self {
        Self::default()
    }

    fn push(&self, kind: &str, message: &str) {
        let mut events = self.inner.lock().expect("mcp event log poisoned");
        events.push_back(McpLogEvent {
            at_ms: super::super::now_ms(),
            kind: kind.to_owned(),
            message: message.to_owned(),
        });
        while events.len() > LOG_EVENTS_MAX {
            events.pop_front();
        }
    }

    pub fn started(&self, message: &str) {
        self.push(LOG_EVENT_STARTED, message);
    }
    pub fn stopped(&self, message: &str) {
        self.push(LOG_EVENT_STOPPED, message);
    }
    pub fn failed(&self, message: &str) {
        self.push(LOG_EVENT_FAILED, message);
    }
    pub fn catalog(&self, message: &str) {
        self.push(LOG_EVENT_CATALOG, message);
    }
    pub fn server_log(&self, message: &str) {
        self.push(LOG_EVENT_SERVER_LOG, message);
    }
    pub fn transport(&self, message: &str) {
        self.push(LOG_EVENT_TRANSPORT, message);
    }

    pub fn snapshot(&self) -> Vec<McpLogEvent> {
        self.inner
            .lock()
            .expect("mcp event log poisoned")
            .iter()
            .cloned()
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_latest_events() {
        let log = EventLog::new();
        for i in 0..(LOG_EVENTS_MAX + 5) {
            log.started(&format!("{i}"));
        }
        log.failed("boom");
        let events = log.snapshot();
        assert_eq!(events.len(), LOG_EVENTS_MAX);
        assert_eq!(events.last().unwrap().kind, LOG_EVENT_FAILED);
    }
}
