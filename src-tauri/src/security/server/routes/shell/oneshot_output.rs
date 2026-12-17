//! 本地 oneshot 输出超限处理：全文落盘 terminal_log，回给模型的 stdout / stderr 只留开头与末尾。
//!
//! 全文可由 Agent 用只读文件工具按日志路径自行检索，因此回执只需够判断成败：
//! 末尾放汇总与最后的报错，开头保住 rustc / tsc / pytest 这类工具的第一个报错（常是根因）。
//! 32KB/流约 8k–16k token，有日志兜底后不值得整段塞进上下文。

use crate::security::exec::OneshotOutput;
use crate::security::redaction::redact_sensitive;
use crate::terminal::TerminalSessionManager;
use std::path::Path;

/// 任一流超过该字节数即落盘（约 2k–3k token）；不超过时全文返回。
const SPILL_THRESHOLD_BYTES: usize = 8 * 1024;
/// 落盘后每流保留的开头字节数。
const KEEP_HEAD_BYTES: usize = 1024;
/// 落盘后每流保留的末尾字节数。
const KEEP_TAIL_BYTES: usize = 3 * 1024;
/// 开头与末尾之间的省略标记；`{}` 为被省略的字节数。
const ELISION_MARKER_PREFIX: &str = "\n... [中间省略 ";
const ELISION_MARKER_SUFFIX: &str = " 字节，完整输出见日志] ...\n";

/// 落盘阈值与留存长度；测试用小参数覆盖。
#[derive(Clone, Copy)]
pub(super) struct SpillLimits {
    pub threshold: usize,
    pub head: usize,
    pub tail: usize,
}

pub(super) const LOCAL_SPILL_LIMITS: SpillLimits = SpillLimits {
    threshold: SPILL_THRESHOLD_BYTES,
    head: KEEP_HEAD_BYTES,
    tail: KEEP_TAIL_BYTES,
};

// 留存长度必须小于阈值，否则刚超阈值的输出会落盘却一字不省。
const _: () = assert!(KEEP_HEAD_BYTES + KEEP_TAIL_BYTES < SPILL_THRESHOLD_BYTES);

/// 超限时附在回执里的落盘信息。
pub(super) struct OneshotSpill {
    pub log_path: Option<String>,
    pub stdout_total_bytes: usize,
    pub stderr_total_bytes: usize,
}

/// `out` 已解码、已打码（secret_env）。任一路超过阈值时写全文日志，并把超长的流
/// 截成「开头 + 省略标记 + 末尾」。
pub(super) async fn spill_if_oversized(
    terminal: &TerminalSessionManager,
    log_root: &Path,
    call_id: Option<&str>,
    command: &str,
    out: &mut OneshotOutput,
    limits: SpillLimits,
) -> Option<OneshotSpill> {
    if out.stdout.len() <= limits.threshold && out.stderr.len() <= limits.threshold {
        return None;
    }
    let stdout_total_bytes = out.stdout.len();
    let stderr_total_bytes = out.stderr.len();
    let content = full_log_text(command, out);
    let log_path = terminal
        .write_oneshot_log(log_root, call_id, &content)
        .await
        .map(|path| path.to_string_lossy().to_string());
    keep_head_and_tail(&mut out.stdout, limits);
    keep_head_and_tail(&mut out.stderr, limits);
    out.truncated = true;
    Some(OneshotSpill {
        log_path,
        stdout_total_bytes,
        stderr_total_bytes,
    })
}

fn full_log_text(command: &str, out: &OneshotOutput) -> String {
    format!(
        "[command]\n{}\n\n[stdout]\n{}\n\n[stderr]\n{}\n\n[exit_code: {}]\n",
        redact_sensitive(command),
        out.stdout,
        out.stderr,
        out.exit_code
    )
}

/// 超过阈值时只留开头 `head` 与末尾 `tail` 字节，中间换成省略标记，返回是否截断。
///
/// 切口尽量落在换行上（不留半行），窗口内没有换行时退回 UTF-8 字符边界。
fn keep_head_and_tail(text: &mut String, limits: SpillLimits) -> bool {
    if text.len() <= limits.threshold || text.len() <= limits.head + limits.tail {
        return false;
    }
    let head_end = head_cut(text, limits.head);
    let tail_start = tail_cut(text, text.len() - limits.tail);
    let omitted = tail_start - head_end;
    let mut kept =
        String::with_capacity(limits.head + limits.tail + ELISION_MARKER_PREFIX.len() * 2);
    kept.push_str(&text[..head_end]);
    kept.push_str(ELISION_MARKER_PREFIX);
    kept.push_str(&omitted.to_string());
    kept.push_str(ELISION_MARKER_SUFFIX);
    kept.push_str(&text[tail_start..]);
    *text = kept;
    true
}

/// 开头的结束位置：`max` 内最后一个换行之后；没有换行就向前退到字符边界。
fn head_cut(text: &str, max: usize) -> usize {
    let mut end = max.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].rfind('\n').map_or(end, |at| at + 1)
}

/// 末尾的起始位置：`from` 之后第一个换行之后；没有换行就向后推到字符边界。
fn tail_cut(text: &str, from: usize) -> usize {
    let mut start = from;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    if start > 0 && text.as_bytes()[start - 1] == b'\n' {
        return start;
    }
    match text[start..].find('\n') {
        Some(at) if start + at + 1 < text.len() => start + at + 1,
        _ => start,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{AccountScope, AccountScopeSnapshot};
    use std::sync::Arc;

    fn manager(root: &Path) -> TerminalSessionManager {
        TerminalSessionManager::new(
            root.to_path_buf(),
            Arc::new(AccountScope::new(AccountScopeSnapshot {
                user_root: root.to_path_buf(),
                ..Default::default()
            })),
        )
    }

    const SMALL: SpillLimits = SpillLimits {
        threshold: 64,
        head: 16,
        tail: 24,
    };

    #[test]
    fn keeps_short_text_untouched() {
        let mut text = "hello".to_string();
        assert!(!keep_head_and_tail(&mut text, SMALL));
        assert_eq!(text, "hello");
    }

    #[test]
    fn keeps_head_and_tail_and_respects_utf8_boundary() {
        let mut text = format!("首个报错{}结尾报错", "中".repeat(100));
        assert!(keep_head_and_tail(&mut text, SMALL));
        assert!(text.starts_with("首个报错"));
        assert!(text.ends_with("结尾报错"));
        assert!(text.contains(ELISION_MARKER_PREFIX));
        let body_len = text.len() - ELISION_MARKER_PREFIX.len() - ELISION_MARKER_SUFFIX.len();
        assert!(body_len <= SMALL.head + SMALL.tail + 4, "len={body_len}");
    }

    #[test]
    fn cuts_align_to_line_boundaries() {
        let lines: String = (0..40).map(|i| format!("line-{i:02}\n")).collect();
        let mut text = lines.clone();
        assert!(keep_head_and_tail(&mut text, SMALL));
        let (head, rest) = text.split_once(ELISION_MARKER_PREFIX).unwrap();
        let (_, tail) = rest.split_once(ELISION_MARKER_SUFFIX).unwrap();
        assert!(head.starts_with("line-00\n") && head.ends_with('\n'));
        assert!(tail.starts_with("line-37\n") && tail.ends_with("line-39\n"));
        let omitted = lines.len() - head.len() - tail.len();
        assert!(text.contains(&format!(
            "{ELISION_MARKER_PREFIX}{omitted}{ELISION_MARKER_SUFFIX}"
        )));
    }

    #[test]
    fn production_limits_cap_reply_well_below_legacy_32kb() {
        let mut text = "x\n".repeat(50_000);
        assert!(keep_head_and_tail(&mut text, LOCAL_SPILL_LIMITS));
        assert!(text.len() < KEEP_HEAD_BYTES + KEEP_TAIL_BYTES + 128);
    }

    #[tokio::test]
    async fn oversized_output_spills_full_text_and_returns_tail() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        let terminal = manager(&dir);
        let head = "HEAD-LINE\n".repeat(50);
        let mut out = OneshotOutput {
            stdout: format!("FIRST-ERROR\n{head}FINAL-ERROR"),
            stderr: "warn".into(),
            exit_code: 1,
            truncated: false,
        };
        let spill =
            spill_if_oversized(&terminal, &dir, Some("call_1"), "npm test", &mut out, SMALL)
                .await
                .expect("spilled");

        assert!(out.truncated);
        assert!(out.stdout.starts_with("FIRST-ERROR\n"));
        assert!(out.stdout.ends_with("FINAL-ERROR"));
        assert!(out.stdout.contains(ELISION_MARKER_PREFIX));
        assert_eq!(out.stderr, "warn", "short stream stays intact");
        assert_eq!(
            spill.stdout_total_bytes,
            "FIRST-ERROR\n".len() + head.len() + "FINAL-ERROR".len()
        );
        let log_path = spill.log_path.expect("log path");
        assert!(log_path.ends_with("oneshot-call_1.txt"));
        let logged = std::fs::read_to_string(&log_path).unwrap();
        assert!(logged.contains("npm test"));
        assert!(logged.contains(&head));
        assert!(logged.contains("[exit_code: 1]"));
    }

    #[tokio::test]
    async fn small_output_does_not_spill() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        let terminal = manager(&dir);
        let mut out = OneshotOutput {
            stdout: "ok".into(),
            stderr: String::new(),
            exit_code: 0,
            truncated: false,
        };
        assert!(
            spill_if_oversized(&terminal, &dir, None, "echo ok", &mut out, SMALL)
                .await
                .is_none()
        );
        assert!(!out.truncated);
    }
}
