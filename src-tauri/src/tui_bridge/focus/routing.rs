//! 宿主盯梢事件 → 专注会话：进程内只装一次三个监听，按宿主盯梢 id 找到会话与目标。
//!
//! - `focus_change` / `focus_terminal_trigger`：直接记进闸门（同步、只动内存）；
//! - `focus_watch_stopped`：要去枚举窗口、可能重新开盯，转给会话循环异步处理。
//!
//! 图形版自己的盯梢也发这些事件，查不到会话的一律忽略。

use std::sync::OnceLock;

use serde_json::Value;

use super::body::Trigger;
use super::registry::{self, now_ms, RunnerEvent};
use crate::ipc::constants::events as ipc_events;
use crate::tui_bridge::host_feed;

/// `focus_terminal_trigger` 的 `reason` / `code_source` 线上值。
const REASON_KEYWORD: &str = "keyword";
const REASON_EXIT_CODE: &str = "exit_code";
const CODE_SOURCE_COLLAPSED: &str = "collapsed";

static INSTALLED: OnceLock<()> = OnceLock::new();

/// 装订阅（第一次开始专注时调用；之后再调什么都不做）。落后丢事件只记 warn（见 [`host_feed`]）：
/// 变化与命中只影响闸门计时，下一次还会再来；丢了停止事件的盯梢要等用户叫停或连接断开才收。
pub(super) fn ensure_listeners() {
    INSTALLED.get_or_init(|| {
        host_feed::forward(
            ipc_events::FOCUS_CHANGE,
            |payload| {
                if let Some(host_id) = host_watch_id(&payload) {
                    on_change(host_id);
                }
            },
            |_| {},
        );
        host_feed::forward(
            ipc_events::FOCUS_TERMINAL_TRIGGER,
            |payload| {
                if let Some((host_id, trigger)) = parse_trigger(&payload) {
                    on_trigger(host_id, trigger);
                }
            },
            |_| {},
        );
        host_feed::forward(
            ipc_events::FOCUS_WATCH_STOPPED,
            |payload| {
                if let Some((host_id, reason)) = parse_stopped(&payload) {
                    on_stopped(host_id, reason);
                }
            },
            |_| {},
        );
    });
}

fn host_watch_id(payload: &Value) -> Option<&str> {
    payload.get("watch_id").and_then(Value::as_str)
}

/// 命中事件 → （宿主盯梢 id，命中了什么）。纯函数。
pub(super) fn parse_trigger(payload: &Value) -> Option<(&str, Trigger)> {
    let host_id = host_watch_id(payload)?;
    let trigger = match payload.get("reason").and_then(Value::as_str)? {
        REASON_KEYWORD => Trigger::Keyword(
            payload
                .get("keyword")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
        ),
        REASON_EXIT_CODE => Trigger::ExitCode {
            code: payload
                .get("exit_code")
                .and_then(Value::as_i64)
                .and_then(|code| i32::try_from(code).ok()),
            collapsed: payload.get("code_source").and_then(Value::as_str)
                == Some(CODE_SOURCE_COLLAPSED),
        },
        _ => return None,
    };
    Some((host_id, trigger))
}

/// 停止事件 → （宿主盯梢 id，停止原因）。纯函数。
pub(super) fn parse_stopped(payload: &Value) -> Option<(&str, String)> {
    let reason = payload.get("reason").and_then(Value::as_str)?;
    Some((host_watch_id(payload)?, reason.to_owned()))
}

fn on_change(host_id: &str) {
    let now = now_ms();
    registry::with_host_watch(host_id, |session, index| {
        let watch = &session.watches[index];
        if watch.is_live() {
            let (id, kind) = (watch.watch_id.clone(), watch.kind.source());
            session.gate.note(now, &id, kind);
        }
    });
}

fn on_trigger(host_id: &str, trigger: Trigger) {
    let now = now_ms();
    registry::with_host_watch(host_id, |session, index| {
        let watch = &mut session.watches[index];
        if !watch.is_live() {
            return;
        }
        // 回答期间的命中被闸门忽略时也记下：下一轮正文按最近一次命中写原因。
        watch.last_trigger = Some(trigger);
        let (id, kind) = (watch.watch_id.clone(), watch.kind.source());
        session.gate.note(now, &id, kind);
    });
}

fn on_stopped(host_id: &str, reason: String) {
    registry::with_host_watch(host_id, |session, index| {
        let watch = &mut session.watches[index];
        // 宿主那边已经停了：先摘掉，免得停会话时再叫停一次、或者重复路由。
        watch.host_watch_id = None;
        let event = RunnerEvent::Stopped {
            watch_id: watch.watch_id.clone(),
            reason,
        };
        let _ = session.events.send(event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keyword_and_exit_code_triggers_parse() {
        let keyword = json!({ "watch_id": "h1", "reason": "keyword", "keyword": "panic" });
        assert_eq!(
            parse_trigger(&keyword),
            Some(("h1", Trigger::Keyword("panic".into())))
        );
        let exit = json!({ "watch_id": "h2", "reason": "exit_code", "exit_code": 1,
                           "code_source": "collapsed" });
        assert_eq!(
            parse_trigger(&exit),
            Some((
                "h2",
                Trigger::ExitCode {
                    code: Some(1),
                    collapsed: true
                }
            ))
        );
        let plain = json!({ "watch_id": "h3", "reason": "exit_code", "exit_code": 2,
                            "code_source": "process" });
        assert!(matches!(
            parse_trigger(&plain),
            Some((
                _,
                Trigger::ExitCode {
                    collapsed: false,
                    ..
                }
            ))
        ));
        assert_eq!(
            parse_trigger(&json!({ "watch_id": "h4", "reason": "?" })),
            None
        );
    }

    #[test]
    fn stopped_events_need_an_id_and_a_reason() {
        let payload = json!({ "watch_id": "h1", "reason": "target_gone", "message": "" });
        assert_eq!(parse_stopped(&payload), Some(("h1", "target_gone".into())));
        assert_eq!(parse_stopped(&json!({ "watch_id": "h1" })), None);
    }
}
