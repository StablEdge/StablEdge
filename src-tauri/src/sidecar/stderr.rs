//! sidecar stderr 环形缓冲与分级（P7-7 PR-G 拆分）。
//!
//! 启动失败诊断需要"sidecar 最近若干行 stderr"上下文。`StderrBuffer`
//! 用 `Arc<Mutex<VecDeque<String>>>` 实现进程内环形缓冲，超容时丢弃最旧
//! 的一行；`stderr_sample` 用 `; recent stderr: ...` 前缀拼接成附加在
//! 错误消息后的尾巴。容量 [`STDERR_SAMPLE_LINES`] 锁值。
//!
//! [`log_sidecar_stderr`] 负责把每行 stderr 映射到 tracing 级别：sidecar 走
//! stderr 的内容并不都是错误，Python 的 `warnings.warn` 与原生扩展
//! （lancedb / lance 的 Rust 内核，`env_logger` 方括号格式）自带级别的日志
//! 都从这里出来，不分级就会让日常提示在宿主日志里长得像事故。

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

pub(super) const STDERR_SAMPLE_LINES: usize = 20;

pub(super) type StderrBuffer = Arc<Mutex<VecDeque<String>>>;

pub(super) fn push_stderr_sample(buffer: &StderrBuffer, line: String) {
    if let Ok(mut lines) = buffer.lock() {
        if lines.len() >= STDERR_SAMPLE_LINES {
            lines.pop_front();
        }
        lines.push_back(line);
    }
}

pub(super) fn stderr_sample(buffer: &StderrBuffer) -> String {
    let Ok(lines) = buffer.lock() else {
        return String::new();
    };
    if lines.is_empty() {
        String::new()
    } else {
        format!(
            "; recent stderr: {}",
            lines.iter().cloned().collect::<Vec<_>>().join(" | ")
        )
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum SidecarStderrLevel {
    Debug,
    Info,
    Warn,
    Error,
}

/// `warnings.warn` 打到 stderr 的形态是没有级别前缀的两行：
///
/// ```text
/// D:\...\graph.py:149: UserWarning: <消息>
///   <触发告警的那行源码>
/// ```
///
/// 不识别它就会让每条 Python 告警在日志里长得像事故（历史上 LangGraph 的
/// config 注解告警就是这样被记成 ERROR 的）。第二行只有缩进、无任何可判别
/// 特征，只能跟随上一行的级别，因此需要 `previous_was_warning`。
pub(super) fn classify_sidecar_stderr(
    line: &str,
    previous_was_warning: bool,
) -> SidecarStderrLevel {
    let normalized = line.trim_start();
    if normalized.starts_with("INFO:") {
        return SidecarStderrLevel::Info;
    }
    if normalized.starts_with("DEBUG:") {
        return SidecarStderrLevel::Debug;
    }
    if normalized.starts_with("WARNING:")
        || normalized.starts_with("WARN:")
        || is_python_warning_header(normalized)
    {
        return SidecarStderrLevel::Warn;
    }
    if let Some(level) = native_log_level(normalized) {
        return level;
    }
    if previous_was_warning && line.starts_with(char::is_whitespace) {
        return SidecarStderrLevel::Warn;
    }
    SidecarStderrLevel::Error
}

/// 匹配 Rust `env_logger` 的方括号前缀 `[<时间戳> <LEVEL> <target>] <消息>`。
///
/// sidecar 里的原生扩展（lancedb / lance 的 Rust 内核）不走 Python logging，
/// 而是自己往 stderr 打这种格式；不识别就会让 lance 自己标成 WARN 的日常
/// 提示在宿主日志里长得像事故——首次建库时的
/// `[... WARN lance::dataset::write::insert] No existing dataset at ...,
/// it will be created` 就是这样被记成 ERROR 的，而它其实是成功建表的证据。
///
/// **判定收紧到"级别必须是第 2 个 token"**：只要求括号内以空白切分后第二段
/// 是级别字面量，故意**不**校验第一段的时间戳形状（不同 Rust log 后端的时间
/// 格式不一致，锁死会让下一个依赖又漏网）。位置约束已经足够挡住正文里恰好
/// 出现级别词的真实错误（如 `[disk WARN] ...` 这种没有时间戳段的不会命中）。
fn native_log_level(line: &str) -> Option<SidecarStderrLevel> {
    let inner = line.strip_prefix('[')?.split(']').next()?;
    let mut tokens = inner.split_whitespace();
    let _timestamp = tokens.next()?;
    match tokens.next()? {
        "ERROR" => Some(SidecarStderrLevel::Error),
        "WARN" | "WARNING" => Some(SidecarStderrLevel::Warn),
        "INFO" => Some(SidecarStderrLevel::Info),
        // `log` crate 的 TRACE 没有对应的宿主级别，并入 Debug。
        "DEBUG" | "TRACE" => Some(SidecarStderrLevel::Debug),
        _ => None,
    }
}

/// 匹配 `<文件>:<行号>: <类名>Warning: <消息>`。要求行号是纯数字，避免把正文里
/// 恰好出现 "Warning: " 的真实错误误降级。
fn is_python_warning_header(line: &str) -> bool {
    let Some(marker) = line.find("Warning: ") else {
        return false;
    };
    let head = line[..marker].trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_');
    let Some(prefix) = head.strip_suffix(": ") else {
        return false;
    };
    let Some((_, line_number)) = prefix.rsplit_once(':') else {
        return false;
    };
    !line_number.is_empty() && line_number.chars().all(|c| c.is_ascii_digit())
}

/// 返回本行是否属于告警，供下一行判断自己是不是告警的源码回显。
/// uvicorn 访问日志行（`"POST /api/v1/... HTTP/1.1" 200 OK`）的协议段。
///
/// sidecar.log 已带常驻句柄自己记了一份；再逐行转写进 host.log 时，长轮询忙起来一秒十几行，
/// 宿主写盘量翻倍却没有新信息。
const ACCESS_LOG_PROTOCOL_MARKER: &str = " HTTP/1.1\" ";

pub(super) fn is_sidecar_access_log(line: &str) -> bool {
    line.contains(ACCESS_LOG_PROTOCOL_MARKER)
}

pub(super) fn log_sidecar_stderr(line: &str, previous_was_warning: bool) -> bool {
    if is_sidecar_access_log(line) {
        return false;
    }
    match classify_sidecar_stderr(line, previous_was_warning) {
        SidecarStderrLevel::Info => {
            tracing::info!("[sidecar] {}", line);
            false
        }
        SidecarStderrLevel::Debug => {
            tracing::debug!("[sidecar] {}", line);
            false
        }
        SidecarStderrLevel::Warn => {
            tracing::warn!("[sidecar] {}", line);
            true
        }
        SidecarStderrLevel::Error => {
            tracing::error!("[sidecar stderr] {}", line);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uvicorn_access_lines_are_recognised() {
        assert!(is_sidecar_access_log(
            r#"INFO:     127.0.0.1:52011 - "POST /api/v1/agent/workers/poll HTTP/1.1" 200 OK"#
        ));
        assert!(!is_sidecar_access_log(
            "INFO:     Application startup complete."
        ));
        assert!(!is_sidecar_access_log(
            "WARNING: HTTP/1.1 mentioned in prose"
        ));
    }

    #[test]
    fn python_warning_pair_is_not_reported_as_error() {
        // 取自真实 dev 日志：这两行以前整体落到 ERROR。
        let header = concat!(
            r"C:\app\python\app\agent\graph.py:149: UserWarning: ",
            "The 'config' parameter should be typed as 'RunnableConfig'."
        );
        let echo = r#"  graph.add_node("plugin_guard", make_plugin_guard_node())"#;

        assert_eq!(
            classify_sidecar_stderr(header, false),
            SidecarStderrLevel::Warn
        );
        assert_eq!(
            classify_sidecar_stderr(echo, true),
            SidecarStderrLevel::Warn
        );
    }

    #[test]
    fn tracebacks_and_warning_like_prose_stay_errors() {
        // 缩进行只在紧跟告警时降级，否则 traceback 会被整段吞掉。
        assert_eq!(
            classify_sidecar_stderr("Traceback (most recent call last):", false),
            SidecarStderrLevel::Error
        );
        assert_eq!(
            classify_sidecar_stderr(r#"  File "app.py", line 3, in <module>"#, false),
            SidecarStderrLevel::Error
        );
        // 行号必须是纯数字，正文里的 "Warning: " 不足以降级。
        assert_eq!(
            classify_sidecar_stderr("fatal: Warning: disk failed", false),
            SidecarStderrLevel::Error
        );
    }

    #[test]
    fn explicit_level_prefixes_keep_their_mapping() {
        assert_eq!(
            classify_sidecar_stderr("INFO:     127.0.0.1 - \"POST /x\" 200 OK", false),
            SidecarStderrLevel::Info
        );
        assert_eq!(
            classify_sidecar_stderr("DEBUG: detail", false),
            SidecarStderrLevel::Debug
        );
        assert_eq!(
            classify_sidecar_stderr("WARNING: heads up", false),
            SidecarStderrLevel::Warn
        );
    }

    #[test]
    fn native_rust_log_lines_use_their_own_level() {
        // 取自真实 dev 日志：本地知识库首次建库，lance 自己标的是 WARN，
        // 而这行其实是"建表成功"的证据，以前整体落到 ERROR。
        let create = concat!(
            "[2026-07-29T18:17:59Z WARN  lance::dataset::write::insert] ",
            r"No existing dataset at C:\Users\alice\StablEdge\KnowledgeBase\.lancedb\tree_nodes.lance, it will be created"
        );
        assert_eq!(
            classify_sidecar_stderr(create, false),
            SidecarStderrLevel::Warn
        );

        assert_eq!(
            classify_sidecar_stderr("[2026-07-29T18:17:59Z INFO  lance::dataset] opened", false),
            SidecarStderrLevel::Info
        );
        assert_eq!(
            classify_sidecar_stderr("[2026-07-29T18:17:59Z DEBUG lance] detail", false),
            SidecarStderrLevel::Debug
        );
        // 原生 ERROR 必须保持 ERROR——降级只针对级别更低的行。
        assert_eq!(
            classify_sidecar_stderr("[2026-07-29T18:17:59Z ERROR lance] commit failed", false),
            SidecarStderrLevel::Error
        );
    }

    #[test]
    fn bracketed_prose_without_a_level_token_stays_error() {
        // 级别必须落在第 2 个 token；否则正文里出现级别词就能骗过分级器。
        assert_eq!(
            classify_sidecar_stderr("[disk] WARN: failed", false),
            SidecarStderrLevel::Error
        );
        assert_eq!(
            classify_sidecar_stderr("[fatal WARNING-ish state] aborting", false),
            SidecarStderrLevel::Error
        );
        assert_eq!(
            classify_sidecar_stderr("[only-one-token]", false),
            SidecarStderrLevel::Error
        );
    }

    #[test]
    fn stderr_sample_keeps_recent_lines_only() {
        let buffer: StderrBuffer = Arc::new(Mutex::new(VecDeque::new()));
        for i in 0..(STDERR_SAMPLE_LINES + 3) {
            push_stderr_sample(&buffer, format!("line-{i}"));
        }

        let sample = stderr_sample(&buffer);
        assert!(!sample.contains("line-0"));
        assert!(sample.contains("line-3"));
        assert!(sample.contains(&format!("line-{}", STDERR_SAMPLE_LINES + 2)));
    }

    #[test]
    fn stderr_sample_empty_returns_empty_string() {
        let buffer: StderrBuffer = Arc::new(Mutex::new(VecDeque::new()));
        let s = stderr_sample(&buffer);
        assert!(s.is_empty(), "empty buffer should produce empty string");
    }
}
