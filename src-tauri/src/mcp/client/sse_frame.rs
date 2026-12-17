//! `text/event-stream` 帧解析（WHATWG HTML §9.2「event stream interpretation」的子集），
//! 只服务旧 HTTP+SSE 传输：增量喂字节，按空行切事件；`event` / `data` 多行 / 注释行 / CR、LF、CRLF
//! 都按规范处理，`id` / `retry` 忽略（旧协议不做断线续传）。
//!
//! 单个事件累计超过 [`SSE_EVENT_MAX_BYTES`] 时报错（服务器发失控数据时不无限占内存）。

use super::super::constants_sse::{SSE_DEFAULT_EVENT, SSE_EVENT_MAX_BYTES};

const FIELD_EVENT: &str = "event";
const FIELD_DATA: &str = "data";
const COMMENT_PREFIX: u8 = b':';
const FIELD_SEPARATOR: char = ':';
const LEADING_SPACE: char = ' ';
const LINE_FEED: u8 = b'\n';
const CARRIAGE_RETURN: u8 = b'\r';
const DATA_JOIN: char = '\n';

/// 一个完整事件。`event` 缺省为 `message`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    pub event: String,
    pub data: String,
}

/// 单个事件超过大小上限。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SseFrameTooLarge;

impl std::fmt::Display for SseFrameTooLarge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("server-sent event exceeds the size limit")
    }
}

impl std::error::Error for SseFrameTooLarge {}

#[derive(Default)]
pub struct SseParser {
    /// 尚未遇到行尾的半行字节。
    pending: Vec<u8>,
    /// 上一块以 CR 结尾：下一块开头的 LF 属于同一个 CRLF，要跳过。
    after_cr: bool,
    event: Option<String>,
    data: Option<String>,
    /// 当前事件已累计的字节数（含半行）。
    size: usize,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// 喂一块字节，返回其中完整结束的事件。
    pub fn feed(&mut self, chunk: &[u8]) -> Result<Vec<SseEvent>, SseFrameTooLarge> {
        let mut out = Vec::new();
        for &byte in chunk {
            if self.after_cr {
                self.after_cr = false;
                if byte == LINE_FEED {
                    continue;
                }
            }
            match byte {
                LINE_FEED | CARRIAGE_RETURN => {
                    self.after_cr = byte == CARRIAGE_RETURN;
                    let line = std::mem::take(&mut self.pending);
                    if let Some(event) = self.line(&line) {
                        out.push(event);
                    }
                }
                _ => {
                    self.size += 1;
                    if self.size > SSE_EVENT_MAX_BYTES {
                        return Err(SseFrameTooLarge);
                    }
                    self.pending.push(byte);
                }
            }
        }
        Ok(out)
    }

    /// 处理一整行；空行派发事件。
    fn line(&mut self, raw: &[u8]) -> Option<SseEvent> {
        if raw.is_empty() {
            return self.dispatch();
        }
        if raw[0] == COMMENT_PREFIX {
            // 注释（保活）不进事件，也不计入大小上限。
            self.size = self.size.saturating_sub(raw.len());
            return None;
        }
        let text = String::from_utf8_lossy(raw);
        let (field, value) = match text.split_once(FIELD_SEPARATOR) {
            Some((field, value)) => (field, value.strip_prefix(LEADING_SPACE).unwrap_or(value)),
            None => (text.as_ref(), ""),
        };
        match field {
            FIELD_EVENT => self.event = Some(value.to_owned()),
            FIELD_DATA => match &mut self.data {
                Some(data) => {
                    data.push(DATA_JOIN);
                    data.push_str(value);
                }
                None => self.data = Some(value.to_owned()),
            },
            _ => {}
        }
        None
    }

    /// 规范：没有 data 字段的事件不派发（只清空缓冲）。
    fn dispatch(&mut self) -> Option<SseEvent> {
        self.size = 0;
        let event = self.event.take();
        let data = self.data.take()?;
        Some(SseEvent {
            event: event
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| SSE_DEFAULT_EVENT.to_owned()),
            data,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(input: &str) -> Vec<SseEvent> {
        SseParser::new().feed(input.as_bytes()).unwrap()
    }

    fn event(name: &str, data: &str) -> SseEvent {
        SseEvent {
            event: name.into(),
            data: data.into(),
        }
    }

    #[test]
    fn endpoint_and_message_events() {
        let events =
            parse("event: endpoint\ndata: /messages?session=1\n\nevent: message\ndata: {}\n\n");
        assert_eq!(
            events,
            vec![
                event("endpoint", "/messages?session=1"),
                event("message", "{}")
            ]
        );
    }

    #[test]
    fn multi_line_data_is_joined_with_newlines() {
        let events = parse("data: {\"a\":\ndata:1}\n\n");
        assert_eq!(events, vec![event("message", "{\"a\":\n1}")]);
    }

    #[test]
    fn comments_and_unknown_fields_are_ignored() {
        let events = parse(": keep-alive\n\nid: 7\nretry: 100\nfoo: bar\nevent: ping\ndata: x\n\n");
        assert_eq!(events, vec![event("ping", "x")]);
    }

    #[test]
    fn events_without_data_are_not_dispatched() {
        assert!(parse("event: endpoint\n\n").is_empty());
        assert!(parse("data: half").is_empty());
    }

    #[test]
    fn crlf_and_cr_split_across_chunks() {
        let mut parser = SseParser::new();
        assert!(parser.feed(b"event: message\r").unwrap().is_empty());
        assert!(parser.feed(b"\ndata: a\r").unwrap().is_empty());
        assert_eq!(parser.feed(b"\n\r\n").unwrap(), vec![event("message", "a")]);
        assert!(parser.feed(b"\n").unwrap().is_empty());
        let mut cr_only = SseParser::new();
        assert_eq!(
            cr_only.feed(b"data: b\r\r").unwrap(),
            vec![event("message", "b")]
        );
    }

    #[test]
    fn field_without_colon_and_no_space_value() {
        assert_eq!(parse("data\n\n"), vec![event("message", "")]);
        assert_eq!(parse("data:x\n\n"), vec![event("message", "x")]);
    }

    #[test]
    fn keep_alive_comments_do_not_count_towards_the_limit() {
        let mut parser = SseParser::new();
        let comment = format!(":{}\n", "k".repeat(SSE_EVENT_MAX_BYTES / 2));
        for _ in 0..3 {
            assert!(parser.feed(comment.as_bytes()).unwrap().is_empty());
        }
        assert_eq!(
            parser.feed(b"data: ok\n\n").unwrap(),
            vec![event("message", "ok")]
        );
    }

    #[test]
    fn oversized_event_is_rejected() {
        let mut parser = SseParser::new();
        let big = vec![b'a'; SSE_EVENT_MAX_BYTES + 1];
        assert_eq!(parser.feed(&big), Err(SseFrameTooLarge));
    }
}
