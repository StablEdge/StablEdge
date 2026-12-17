//! 导入进度与取消：进度限频（每 100 ms 最多一条），以及在读包时顺带计字节、查取消的读取器。
//! 按 requestId 登记取消标记的表在命令层（`commands::ui_theme::import`）。

use super::constants::PROGRESS_INTERVAL_MS;
use std::io::{self, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const CANCELLED_MESSAGE: &str = "theme import cancelled";

/// 进度限频：`force` 用于阶段切换和结束，总会放行。
pub struct ProgressThrottle {
    last: Option<Instant>,
    interval: Duration,
}

impl Default for ProgressThrottle {
    fn default() -> Self {
        Self {
            last: None,
            interval: Duration::from_millis(PROGRESS_INTERVAL_MS),
        }
    }
}

impl ProgressThrottle {
    pub fn ready(&mut self, force: bool) -> bool {
        let now = Instant::now();
        if force
            || self
                .last
                .is_none_or(|last| now.duration_since(last) >= self.interval)
        {
            self.last = Some(now);
            return true;
        }
        false
    }
}

/// 读包时计已读字节并查取消。取消以 IO 错误冒出去，调用方再按标记换成 `UI_THEME_CANCELLED`。
pub struct ProgressReader<'a, R> {
    inner: R,
    done: u64,
    cancel: &'a AtomicBool,
    report: &'a mut dyn FnMut(u64),
}

impl<'a, R> ProgressReader<'a, R> {
    pub fn new(inner: R, cancel: &'a AtomicBool, report: &'a mut dyn FnMut(u64)) -> Self {
        Self {
            inner,
            done: 0,
            cancel,
            report,
        }
    }
}

impl<R: Read> Read for ProgressReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.cancel.load(Ordering::SeqCst) {
            // 用 Other 而不是 Interrupted：read_exact / io::copy 会把 Interrupted 当成重试。
            return Err(io::Error::other(CANCELLED_MESSAGE));
        }
        let read = self.inner.read(buf)?;
        self.done = self.done.saturating_add(read as u64);
        (self.report)(self.done);
        Ok(read)
    }
}

impl<R: Seek> Seek for ProgressReader<'_, R> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.inner.seek(pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reader_stops_after_cancel() {
        let flag = AtomicBool::new(false);
        let mut seen = 0u64;
        let mut report = |done: u64| seen = done;
        let mut reader = ProgressReader::new(io::Cursor::new(vec![1u8; 10]), &flag, &mut report);
        let mut buf = [0u8; 4];
        assert_eq!(reader.read(&mut buf).unwrap(), 4);
        flag.store(true, Ordering::SeqCst);
        assert!(reader.read(&mut buf).is_err());
        drop(reader);
        assert_eq!(seen, 4);
    }

    #[test]
    fn throttle_lets_forced_updates_through() {
        let mut throttle = ProgressThrottle::default();
        assert!(throttle.ready(false));
        assert!(!throttle.ready(false));
        assert!(throttle.ready(true));
    }
}
