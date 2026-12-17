use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use super::*;

#[derive(Clone, Default)]
struct Capture(Arc<Mutex<Vec<u8>>>);

impl Write for Capture {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// 用与 host.log 相同的 fmt 层把一批前端日志写进内存，返回落盘文本。
fn capture_batch(entries: &[FrontendLogEntry]) -> String {
    let capture = Capture::default();
    let writer = capture.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .with_ansi(false)
        .finish();
    tracing::subscriber::with_default(subscriber, || write_batch(entries));
    let bytes = capture.0.lock().unwrap().clone();
    String::from_utf8(bytes).unwrap()
}

fn entry(level: FrontendLogLevel, message: &str, count: u32) -> FrontendLogEntry {
    FrontendLogEntry {
        level,
        message: message.to_string(),
        count,
    }
}

#[test]
fn frontend_log_lines_carry_source_tag_target_and_level() {
    let out = capture_batch(&[
        entry(FrontendLogLevel::Warn, "[withdraw] rollback failed", 1),
        entry(FrontendLogLevel::Error, "boom", 3),
    ]);
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("WARN"));
    assert!(lines[0].contains("frontend:"));
    assert!(lines[0].contains("[frontend] [withdraw] rollback failed"));
    assert!(!lines[0].contains("(x1)"));
    assert!(lines[1].contains("ERROR"));
    assert!(lines[1].contains("[frontend] boom (x3)"));
}

#[test]
fn frontend_log_truncates_overlong_message_on_char_boundary() {
    let long = "撤".repeat(FRONTEND_LOG_MAX_MESSAGE_CHARS + 500);
    let line = format_entry(&entry(FrontendLogLevel::Warn, &long, 1));
    let body = line
        .strip_prefix(&format!("{FRONTEND_LOG_SOURCE_TAG} "))
        .unwrap();
    assert_eq!(
        body.chars().count(),
        FRONTEND_LOG_MAX_MESSAGE_CHARS + "...".len()
    );
    assert!(body.ends_with("..."));
}

#[test]
fn frontend_log_redacts_secrets_again_on_host_side() {
    let line = format_entry(&entry(
        FrontendLogLevel::Error,
        "Bearer abcdefghijkl access_token=tok-123 mail alice@example.com",
        1,
    ));
    assert!(!line.contains("abcdefghijkl"));
    assert!(!line.contains("tok-123"));
    assert!(!line.contains("alice@example.com"));
    assert!(line.contains("[REDACTED]"));
}

/// 同 [`capture_batch`]，但用指定的过滤器（真实 host.log 过滤器或放开到 DEBUG）。
fn capture_batch_filtered(
    entries: &[FrontendLogEntry],
    filter: tracing_subscriber::EnvFilter,
) -> String {
    let capture = Capture::default();
    let writer = capture.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .with_ansi(false)
        .with_env_filter(filter)
        .finish();
    tracing::subscriber::with_default(subscriber, || write_batch(entries));
    let bytes = capture.0.lock().unwrap().clone();
    String::from_utf8(bytes).unwrap()
}

#[test]
fn frontend_trace_levels_deserialize_from_snake_case() {
    let parsed: Vec<FrontendLogEntry> = serde_json::from_str(
        r#"[{"level":"info","message":"a","count":1},{"level":"debug","message":"b","count":2}]"#,
    )
    .unwrap();
    assert_eq!(parsed[0].level, FrontendLogLevel::Info);
    assert_eq!(parsed[1].level, FrontendLogLevel::Debug);
}

#[test]
fn frontend_trace_levels_land_on_trace_target() {
    let out = capture_batch_filtered(
        &[
            entry(FrontendLogLevel::Info, "[ime-anchor] page focus", 1),
            entry(FrontendLogLevel::Debug, "[ime-anchor] reanchored", 1),
        ],
        tracing_subscriber::EnvFilter::new("debug"),
    );
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("INFO"));
    assert!(lines[0].contains(&format!("{FRONTEND_TRACE_TARGET}:")));
    assert!(lines[0].contains("[frontend] [ime-anchor] page focus"));
    assert!(lines[1].contains("DEBUG"));
    assert!(lines[1].contains(&format!("{FRONTEND_TRACE_TARGET}:")));
}

// `EnvFilter` 的 target 指令按字符串前缀匹配：取证 target 以 `frontend` 开头就会被
// `frontend=warn` 吞掉 info（曾叫 `frontend_trace`，下面的过滤器用例因此失败）。
#[test]
fn trace_target_is_not_shadowed_by_the_warn_only_target() {
    assert!(!FRONTEND_TRACE_TARGET.starts_with(FRONTEND_LOG_TARGET));
}

#[test]
fn host_log_filter_keeps_trace_info_and_drops_trace_debug_by_default() {
    // RUST_LOG 会改变默认过滤（这正是取证时放开 debug 的办法），设了就不按默认断言。
    if std::env::var_os("RUST_LOG").is_some() {
        return;
    }
    let out = capture_batch_filtered(
        &[
            entry(FrontendLogLevel::Info, "[ime-anchor] kept", 1),
            entry(FrontendLogLevel::Debug, "[ime-anchor] dropped", 1),
            entry(FrontendLogLevel::Warn, "still warn", 1),
        ],
        crate::observability::host_log_filter(),
    );
    assert!(out.contains("[ime-anchor] kept"));
    assert!(!out.contains("[ime-anchor] dropped"));
    assert!(out.contains("still warn"));
}

#[test]
fn frontend_log_batch_over_limit_drops_tail_with_one_summary_line() {
    let entries: Vec<FrontendLogEntry> = (0..FRONTEND_LOG_MAX_BATCH_ENTRIES + 7)
        .map(|i| entry(FrontendLogLevel::Warn, &format!("m{i}"), 1))
        .collect();
    let out = capture_batch(&entries);
    assert_eq!(out.lines().count(), FRONTEND_LOG_MAX_BATCH_ENTRIES + 1);
    assert!(out.contains("dropped 7 entries"));
}
