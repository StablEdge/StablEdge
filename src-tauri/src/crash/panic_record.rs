//! panic hook 内把一次 panic 追加为 `exit-history.jsonl` 的事件行。
//!
//! 在既有 crash 报告写盘之后调用；只读 `OnceLock`、不拿锁，失败只走 `eprintln!`。
//! 会话尚未开始（极早期 panic）时直接跳过，上次会话的判定交给下次启动。

use std::panic::PanicHookInfo;

use super::exit_constants::{
    LOCATION_MAX_CHARS, PAYLOAD_MAX_CHARS, THREAD_MAX_CHARS, UNKNOWN_LOCATION,
};
use super::exit_record::{now_rfc3339, ExitReason, ExitRecord};
use super::exit_store;
use super::hook::LOG_TARGET;
use super::report::panic_payload_string;
use super::session::{self, SessionContext};
use crate::security::redaction::redact_and_truncate;

/// panic hook 调用入口。
pub(super) fn write_from_hook(info: &PanicHookInfo<'_>) {
    let Some(context) = session::context() else {
        return;
    };
    if !session::reserve_event_slot() {
        return;
    }
    let location = info
        .location()
        .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
        .unwrap_or_else(|| UNKNOWN_LOCATION.to_string());
    let thread_handle = std::thread::current();
    let thread = thread_handle
        .name()
        .map(str::to_string)
        .unwrap_or_else(|| format!("{:?}", thread_handle.id()));
    let payload = panic_payload_string(info);
    let record = build_panic_record(context, &payload, &location, &thread, now_rfc3339());
    if let Err(error) = exit_store::append_record(&context.history_path, &record) {
        eprintln!("[{LOG_TARGET}] failed to append panic exit record: {error}");
    }
}

/// 纯函数：脱敏、截断后组装 panic 事件记录。
pub(super) fn build_panic_record(
    context: &SessionContext,
    payload: &str,
    location: &str,
    thread: &str,
    at: String,
) -> ExitRecord {
    let mut record = session::incident(context, ExitReason::Panic, at);
    record.payload = Some(redact_and_truncate(payload, PAYLOAD_MAX_CHARS));
    record.location = Some(redact_and_truncate(location, LOCATION_MAX_CHARS));
    record.thread = Some(redact_and_truncate(thread, THREAD_MAX_CHARS));
    record
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crash::exit_record::ExitRecordKind;
    use std::path::PathBuf;

    fn context() -> SessionContext {
        SessionContext {
            history_path: PathBuf::from("unused"),
            marker_path: PathBuf::from("unused"),
            session: "s1".into(),
            started_at: "t0".into(),
            version: "0.4.5".into(),
        }
    }

    #[test]
    fn panic_record_is_redacted_and_truncated() {
        let long_tail = "x".repeat(PAYLOAD_MAX_CHARS * 2);
        let payload = format!("boom Bearer abcdefghijklmn api_key=supersecret {long_tail}");
        let record = build_panic_record(&context(), &payload, "src/a.rs:1:1", "main", "t1".into());
        let stored = record.payload.expect("payload");
        assert!(!stored.contains("abcdefghijklmn"));
        assert!(!stored.contains("supersecret"));
        assert!(stored.chars().count() <= PAYLOAD_MAX_CHARS + "...".len());
        assert_eq!(record.kind, ExitRecordKind::Incident);
        assert_eq!(record.reason, ExitReason::Panic);
        assert_eq!(record.session, "s1");
        assert_eq!(record.location.as_deref(), Some("src/a.rs:1:1"));
        assert_eq!(record.thread.as_deref(), Some("main"));
    }

    #[test]
    fn long_location_and_thread_are_truncated() {
        let location = "p/".repeat(LOCATION_MAX_CHARS);
        let thread = "t".repeat(THREAD_MAX_CHARS * 3);
        let record = build_panic_record(&context(), "x", &location, &thread, "t".into());
        let location = record.location.expect("location");
        assert!(location.chars().count() <= LOCATION_MAX_CHARS + "...".len());
        let thread = record.thread.expect("thread");
        assert!(thread.chars().count() <= THREAD_MAX_CHARS + "...".len());
    }
}
