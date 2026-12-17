//! stderr 环形缓冲（§8.2）：按字节上限保留最近的行，入缓冲前经 [`Masker`] 打码；
//! 不落盘，导出诊断时才写文件。stderr **不当错误**。

use super::super::constants::STDERR_RING_BYTES;
use crate::security::secret_env::mask::Masker;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::Notify;

/// 摘要超长时只留结尾，前面加这个省略号。
const SUMMARY_ELLIPSIS: char = '…';

#[derive(Default)]
struct Ring {
    lines: VecDeque<String>,
    bytes: usize,
    /// 读者已读到 EOF（子进程的 stderr 已关）；`clear` 时复位。
    eof: bool,
}

/// 多个读者共享；服务器重启后保留旧内容，便于看上次为何退出。
#[derive(Clone, Default)]
pub struct StderrRing {
    inner: Arc<Mutex<Ring>>,
    /// 读到 EOF 时唤醒 [`Self::wait_closed`]。
    closed: Arc<Notify>,
}

impl StderrRing {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&self, line: String) {
        let mut ring = self.inner.lock().expect("stderr ring poisoned");
        let line: String = if line.len() > STDERR_RING_BYTES {
            line.chars().take(STDERR_RING_BYTES / 4).collect()
        } else {
            line
        };
        ring.bytes += line.len();
        ring.lines.push_back(line);
        while ring.bytes > STDERR_RING_BYTES {
            let Some(old) = ring.lines.pop_front() else {
                break;
            };
            ring.bytes -= old.len();
        }
    }

    /// 最近 `max` 行（按时间顺序）。
    pub fn tail(&self, max: usize) -> Vec<String> {
        let ring = self.inner.lock().expect("stderr ring poisoned");
        let skip = ring.lines.len().saturating_sub(max);
        ring.lines.iter().skip(skip).cloned().collect()
    }

    /// 最近 `max_lines` 行拼成一段（入缓冲时已打码），超过 `max_chars` 时只留结尾；没有 stderr 时为 `None`。
    pub fn summary(&self, max_lines: usize, max_chars: usize) -> Option<String> {
        let text = self.tail(max_lines).join("\n");
        if text.trim().is_empty() || max_chars == 0 {
            return None;
        }
        let count = text.chars().count();
        if count <= max_chars {
            return Some(text);
        }
        let kept: String = text.chars().skip(count - max_chars + 1).collect();
        Some(format!("{SUMMARY_ELLIPSIS}{kept}"))
    }

    pub fn clear(&self) {
        let mut ring = self.inner.lock().expect("stderr ring poisoned");
        ring.lines.clear();
        ring.bytes = 0;
        ring.eof = false;
    }

    /// 等读者读到 EOF（子进程退出后管道里可能还有最后几行），最多等 `timeout`。
    pub async fn wait_closed(&self, timeout: Duration) {
        // 先登记再查标志：`notify_waiters` 只唤醒已创建的 `Notified`，这样不会漏掉。
        let notified = self.closed.notified();
        if self.inner.lock().expect("stderr ring poisoned").eof {
            return;
        }
        let _ = tokio::time::timeout(timeout, notified).await;
    }

    /// 逐行读取直到 EOF；在后台任务里运行。
    pub async fn pump<R: AsyncRead + Unpin>(self, reader: R, masker: Arc<Masker>) {
        let mut lines = BufReader::new(reader).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => self.push(masker.apply(&line)),
                Ok(None) => break,
                Err(error) => {
                    tracing::debug!(%error, "mcp stderr read ended");
                    break;
                }
            }
        }
        self.inner.lock().expect("stderr ring poisoned").eof = true;
        self.closed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::secret_env::SecretValue;

    #[test]
    fn ring_drops_oldest_beyond_limit() {
        let ring = StderrRing::new();
        let line = "x".repeat(STDERR_RING_BYTES / 2);
        ring.push(line.clone());
        ring.push(line.clone());
        ring.push("tail".into());
        let tail = ring.tail(10);
        assert_eq!(tail.len(), 2);
        assert_eq!(tail.last().unwrap(), "tail");
        assert_eq!(ring.tail(1), vec!["tail".to_owned()]);
    }

    #[tokio::test]
    async fn pump_masks_secrets() {
        let ring = StderrRing::new();
        let masker = Arc::new(Masker::new(&[SecretValue {
            name: "T".into(),
            value: "s3cr3t-value".into(),
        }]));
        let data: &[u8] = b"token=s3cr3t-value\nok\n";
        ring.clone().pump(data, masker).await;
        let lines = ring.tail(10);
        assert_eq!(lines.len(), 2);
        assert!(!lines[0].contains("s3cr3t-value"));
        let summary = ring.summary(20, 2_000).unwrap();
        assert!(!summary.contains("s3cr3t-value") && summary.ends_with("\nok"));
    }

    #[test]
    fn summary_keeps_the_last_lines_within_the_char_cap() {
        let ring = StderrRing::new();
        assert_eq!(ring.summary(20, 2_000), None);
        for i in 0..30 {
            ring.push(format!("line {i:02}"));
        }
        let summary = ring.summary(20, 2_000).unwrap();
        assert_eq!(summary.lines().count(), 20);
        assert!(summary.starts_with("line 10") && summary.ends_with("line 29"));
        let clipped = ring.summary(20, 12).unwrap();
        assert_eq!(clipped.chars().count(), 12);
        assert!(clipped.starts_with(SUMMARY_ELLIPSIS) && clipped.ends_with("line 29"));
    }

    #[tokio::test]
    async fn wait_closed_returns_after_eof_and_times_out_otherwise() {
        let ring = StderrRing::new();
        let started = std::time::Instant::now();
        ring.wait_closed(Duration::from_millis(20)).await;
        assert!(started.elapsed() >= Duration::from_millis(20));
        let data: &[u8] = b"boom\n";
        let waiter = tokio::spawn({
            let ring = ring.clone();
            async move { ring.wait_closed(Duration::from_secs(5)).await }
        });
        ring.clone().pump(data, Arc::new(Masker::default())).await;
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("woken at eof")
            .unwrap();
        let again = ring.wait_closed(Duration::from_secs(5));
        tokio::time::timeout(Duration::from_secs(1), again)
            .await
            .expect("already at eof");
        ring.clear();
        let started = std::time::Instant::now();
        ring.wait_closed(Duration::from_millis(20)).await;
        assert!(started.elapsed() >= Duration::from_millis(20));
    }
}
