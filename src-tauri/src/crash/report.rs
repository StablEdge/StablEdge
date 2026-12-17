//! crash 报告渲染（P7-7 PR-F 拆分）。
//!
//! 把 `panic_hook_info` 加上时间 / 版本 / 平台 / 线程 / 位置 / lifecycle
//! / payload / backtrace / recent_log_lines 渲染为纯文本。`render_report`
//! 与 `build_report` 解耦，前者纯函数便于单测断言字段排布、后者负责 IO
//! 字段（时间戳、生命周期快照读、observability 取最近日志）。

use std::backtrace::Backtrace;
use std::panic::PanicHookInfo;

use chrono::SecondsFormat;

use super::lifecycle::current_lifecycle;

/// 渲染上下文：`build_report` 的纯函数子步骤，便于单测断言字段排布。
pub(super) struct ReportContext<'a> {
    pub timestamp: &'a str,
    pub version: &'a str,
    pub os: &'a str,
    pub arch: &'a str,
    pub family: &'a str,
    pub thread: &'a str,
    pub location: &'a str,
    pub lifecycle_json: &'a str,
    pub payload: &'a str,
    pub backtrace: &'a str,
    pub recent_log_lines: &'a str,
}

pub(super) fn render_report(ctx: &ReportContext<'_>) -> String {
    format!(
        "==== StablEdge host panic ====\n\
         timestamp: {timestamp}\n\
         version: {version}\n\
         os: {os}\n\
         arch: {arch}\n\
         family: {family}\n\
         thread: {thread}\n\
         location: {location}\n\
         lifecycle: {lifecycle}\n\
         payload: {payload}\n\
         backtrace:\n{backtrace}\n\
         recent_log_lines:\n{recent_log_lines}\n",
        timestamp = ctx.timestamp,
        version = ctx.version,
        os = ctx.os,
        arch = ctx.arch,
        family = ctx.family,
        thread = ctx.thread,
        location = ctx.location,
        lifecycle = ctx.lifecycle_json,
        payload = ctx.payload,
        backtrace = ctx.backtrace,
        recent_log_lines = ctx.recent_log_lines,
    )
}

pub(super) fn build_report(info: &PanicHookInfo<'_>) -> String {
    let timestamp = chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let payload = panic_payload_string(info);
    let location = match info.location() {
        Some(loc) => format!("{}:{}:{}", loc.file(), loc.line(), loc.column()),
        None => "<unknown>".to_string(),
    };
    let thread_handle = std::thread::current();
    let thread = match thread_handle.name() {
        Some(name) => name.to_string(),
        None => format!("thread_{:?}", thread_handle.id()),
    };
    let lifecycle_json = serde_json::to_string(&current_lifecycle())
        .unwrap_or_else(|_| String::from("{\"status\":\"unknown\"}"));
    let backtrace = Backtrace::capture().to_string();
    let recent_log_lines = crate::observability::recent_log_lines().join("\n");

    render_report(&ReportContext {
        timestamp: &timestamp,
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        family: std::env::consts::FAMILY,
        thread: &thread,
        location: &location,
        lifecycle_json: &lifecycle_json,
        payload: &payload,
        backtrace: &backtrace,
        recent_log_lines: &recent_log_lines,
    })
}

pub(super) fn panic_payload_string(info: &PanicHookInfo<'_>) -> String {
    let payload = info.payload();
    if let Some(s) = payload.downcast_ref::<&'static str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        format!("<non-string panic payload: {:?}>", payload.type_id())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::redaction::redact_sensitive;

    #[test]
    fn render_report_includes_all_required_fields() {
        let out = render_report(&ReportContext {
            timestamp: "2026-04-27T09:30:00.123Z",
            version: "0.3.0",
            os: "windows",
            arch: "x86_64",
            family: "windows",
            thread: "main",
            location: "src/lib.rs:42:5",
            lifecycle_json: "{\"status\":\"ready\",\"port\":18731}",
            payload: "boom",
            backtrace: "0: <disabled>",
            recent_log_lines: "code=RESOURCE_BUNDLED_PYTHON_MISSING tier=warn",
        });
        for needle in [
            "==== StablEdge host panic ====",
            "timestamp: 2026-04-27T09:30:00.123Z",
            "version: 0.3.0",
            "os: windows",
            "arch: x86_64",
            "family: windows",
            "thread: main",
            "location: src/lib.rs:42:5",
            "lifecycle: {\"status\":\"ready\",\"port\":18731}",
            "payload: boom",
            "backtrace:\n0: <disabled>",
            "recent_log_lines:\ncode=RESOURCE_BUNDLED_PYTHON_MISSING tier=warn",
        ] {
            assert!(
                out.contains(needle),
                "rendered report missing `{needle}`; got:\n{out}"
            );
        }
    }

    #[test]
    fn render_then_redact_strips_credentials_in_payload() {
        let raw = render_report(&ReportContext {
            timestamp: "2026-04-27T09:30:00.000Z",
            version: "0.3.0",
            os: "linux",
            arch: "x86_64",
            family: "unix",
            thread: "tokio-runtime-worker",
            location: "src/state/mod.rs:1:1",
            lifecycle_json: "{\"status\":\"unknown\"}",
            payload:
                "Authorization: Bearer abc.def.ghijklmn token=secret-rotation alice@example.com",
            backtrace: "frame: api_key=sk-1234567890abcdefghijklmnop",
            recent_log_lines: "api_key=sk-1234567890abcdefghijklmnop",
        });
        let redacted = redact_sensitive(&raw);

        assert!(!redacted.contains("abc.def.ghijklmn"));
        assert!(!redacted.contains("secret-rotation"));
        assert!(!redacted.contains("alice@example.com"));
        assert!(!redacted.contains("sk-1234567890abcdefghijklmnop"));

        assert!(redacted.contains("Bearer [REDACTED]"));
        assert!(redacted.contains("token=[REDACTED]"));
        assert!(redacted.contains("[EMAIL_REDACTED]"));
        assert!(redacted.contains("api_key=[REDACTED]"));
    }
}
