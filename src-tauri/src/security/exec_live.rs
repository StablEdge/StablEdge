//! oneshot 命令执行期间的实时输出缓冲（供对话里的终端卡片边跑边看）。
//!
//! `run_oneshot` 本身要等进程结束才把完整输出交还 Sidecar；这里在读取管道的同时
//! 把增量按 `live_id`（= agent 的 `tool_call_id`）登记到进程内缓冲，前端经
//! `terminal_live_output_read` 长轮询拉取。缓冲只服务展示：
//!
//! - 每条缓冲的保留文本有上限（[`LIVE_BUFFER_MAX_BYTES`]），超出丢最早的段，
//!   完整输出仍以命令结束后的工具结果为准；
//! - 结束后的缓冲只保留最近 [`LIVE_FINISHED_KEEP`] 条，足够卡片在工具结果到达前
//!   把尾巴读完，之后由正式结果接管显示；
//! - 进程级单例：Gateway 路由写、Tauri command 读，两者不共享其它状态。

use crate::process::output::{decode_console_bytes, incomplete_utf8_suffix_len};
use crate::security::secret_env::Masker;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;

/// 单条实时缓冲保留的文本上限（字节）。
pub const LIVE_BUFFER_MAX_BYTES: usize = 256 * 1024;
/// 已结束缓冲的保留条数。
pub const LIVE_FINISHED_KEEP: usize = 32;
/// 单条管道未见换行时强制切段的阈值（字节），避免进度条类输出一直攒着不显示。
const PENDING_FLUSH_BYTES: usize = 4096;
/// 长轮询单次等待上限（毫秒）。
pub const LIVE_WAIT_MAX_MS: u64 = 2000;

#[derive(Serialize, specta::Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LiveStream {
    Stdout,
    Stderr,
}

#[derive(Serialize, specta::Type, Clone, Debug, PartialEq, Eq)]
pub struct LiveSegment {
    pub stream: LiveStream,
    pub text: String,
}

/// `terminal_live_output_read` 的返回。`cursor` 是下一次读取的起点（段序号）。
#[derive(Serialize, specta::Type, Clone, Debug, Default, PartialEq, Eq)]
pub struct LiveOutputChunk {
    /// 该 `live_id` 当前是否有缓冲（命令尚未开始或缓冲已淘汰时为 false）。
    pub found: bool,
    pub segments: Vec<LiveSegment>,
    pub cursor: u64,
    pub done: bool,
    /// 请求的起点早于缓冲保留的最早段（中间有段被丢弃）。
    pub dropped_before: bool,
}

#[derive(Default)]
struct LiveState {
    segments: VecDeque<LiveSegment>,
    /// `segments[0]` 的全局序号。
    base: u64,
    bytes: usize,
    pending_stdout: Vec<u8>,
    pending_stderr: Vec<u8>,
    done: bool,
    /// 注入了密钥变量的命令：入缓冲前打码，前端卡片同样看不到值。
    masker: Option<Arc<Masker>>,
}

impl LiveState {
    fn push_text(&mut self, stream: LiveStream, text: String) {
        if text.is_empty() {
            return;
        }
        let text = match &self.masker {
            Some(masker) => masker.apply(&text),
            None => text,
        };
        self.bytes += text.len();
        self.segments.push_back(LiveSegment { stream, text });
        while self.bytes > LIVE_BUFFER_MAX_BYTES && self.segments.len() > 1 {
            if let Some(old) = self.segments.pop_front() {
                self.bytes -= old.text.len();
                self.base += 1;
            }
        }
    }

    fn pending(&mut self, stream: LiveStream) -> &mut Vec<u8> {
        match stream {
            LiveStream::Stdout => &mut self.pending_stdout,
            LiveStream::Stderr => &mut self.pending_stderr,
        }
    }

    fn push_bytes(&mut self, stream: LiveStream, bytes: &[u8]) {
        let pending = self.pending(stream);
        pending.extend_from_slice(bytes);
        // 只在行边界（`\n` / `\r`）切段，保证多字节字符与 GBK 双字节不被切开。
        let cut = if pending.len() >= PENDING_FLUSH_BYTES {
            Some(pending.len() - incomplete_utf8_suffix_len(pending))
        } else {
            pending
                .iter()
                .rposition(|b| *b == b'\n' || *b == b'\r')
                .map(|i| i + 1)
        };
        if let Some(cut) = cut {
            let chunk: Vec<u8> = pending.drain(..cut).collect();
            self.push_text(stream, decode_console_bytes(&chunk));
        }
    }

    fn flush_pending(&mut self) {
        for stream in [LiveStream::Stdout, LiveStream::Stderr] {
            let chunk = std::mem::take(self.pending(stream));
            if !chunk.is_empty() {
                self.push_text(stream, decode_console_bytes(&chunk));
            }
        }
    }

    fn end(&self) -> u64 {
        self.base + self.segments.len() as u64
    }

    fn read_from(&self, from: u64) -> LiveOutputChunk {
        let start = from.max(self.base);
        let skip = (start - self.base) as usize;
        LiveOutputChunk {
            found: true,
            segments: self.segments.iter().skip(skip).cloned().collect(),
            cursor: self.end(),
            done: self.done,
            dropped_before: from < self.base,
        }
    }
}

struct LiveEntry {
    state: Mutex<LiveState>,
    notify: Notify,
}

#[derive(Default)]
struct Registry {
    entries: HashMap<String, Arc<LiveEntry>>,
    finished: VecDeque<String>,
}

fn registry() -> &'static Mutex<Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Registry::default()))
}

fn lookup(live_id: &str) -> Option<Arc<LiveEntry>> {
    registry().lock().ok()?.entries.get(live_id).cloned()
}

/// 一次 oneshot 执行的写入端。drop 时自动标记结束，超时 / 出错路径也不会让
/// 前端一直等。
pub struct LiveSink {
    id: String,
    entry: Arc<LiveEntry>,
}

impl LiveSink {
    /// 为 `live_id` 开一条新缓冲；同 id 的旧缓冲（重试）被替换。
    pub fn open(live_id: &str) -> Option<Self> {
        let live_id = live_id.trim();
        if live_id.is_empty() {
            return None;
        }
        let entry = Arc::new(LiveEntry {
            state: Mutex::new(LiveState::default()),
            notify: Notify::new(),
        });
        let mut reg = registry().lock().ok()?;
        reg.finished.retain(|id| id != live_id);
        if let Some(previous) = reg.entries.insert(live_id.to_string(), entry.clone()) {
            previous.notify.notify_waiters();
        }
        Some(Self {
            id: live_id.to_string(),
            entry,
        })
    }

    pub fn with_masker(self, masker: Arc<Masker>) -> Self {
        if let Ok(mut state) = self.entry.state.lock() {
            state.masker = Some(masker);
        }
        self
    }

    pub fn push(&self, stream: LiveStream, bytes: &[u8]) {
        if let Ok(mut state) = self.entry.state.lock() {
            let before = state.end();
            state.push_bytes(stream, bytes);
            if state.end() == before {
                return;
            }
        }
        self.entry.notify.notify_waiters();
    }
}

impl Drop for LiveSink {
    fn drop(&mut self) {
        if let Ok(mut state) = self.entry.state.lock() {
            state.flush_pending();
            state.done = true;
        }
        self.entry.notify.notify_waiters();
        let Ok(mut reg) = registry().lock() else {
            return;
        };
        // 只有登记的仍是本条缓冲才记入淘汰队列（期间可能被同 id 重试替换）。
        if reg
            .entries
            .get(&self.id)
            .is_some_and(|e| Arc::ptr_eq(e, &self.entry))
        {
            reg.finished.push_back(self.id.clone());
            while reg.finished.len() > LIVE_FINISHED_KEEP {
                if let Some(old) = reg.finished.pop_front() {
                    reg.entries.remove(&old);
                }
            }
        }
    }
}

/// 读取 `from_cursor` 之后的增量；`wait_ms > 0` 且暂无新段、尚未结束时阻塞等待。
pub async fn read_live(live_id: &str, from_cursor: u64, wait_ms: u64) -> LiveOutputChunk {
    let Some(entry) = lookup(live_id) else {
        return LiveOutputChunk::default();
    };
    let wait = Duration::from_millis(wait_ms.min(LIVE_WAIT_MAX_MS));
    let notified = entry.notify.notified();
    tokio::pin!(notified);
    // 先登记等待再检查状态，避免"检查完、登记前"到达的通知丢失。
    notified.as_mut().enable();
    let snapshot = match entry.state.lock() {
        Ok(state) => state.read_from(from_cursor),
        Err(_) => return LiveOutputChunk::default(),
    };
    if !snapshot.segments.is_empty() || snapshot.done || wait.is_zero() {
        return snapshot;
    }
    let _ = tokio::time::timeout(wait, notified).await;
    let chunk = match entry.state.lock() {
        Ok(state) => state.read_from(from_cursor),
        Err(_) => LiveOutputChunk::default(),
    };
    chunk
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(chunk: &LiveOutputChunk) -> Vec<(LiveStream, &str)> {
        chunk
            .segments
            .iter()
            .map(|s| (s.stream, s.text.as_str()))
            .collect()
    }

    #[tokio::test]
    async fn segments_split_on_line_boundaries_and_flush_on_drop() {
        let sink = LiveSink::open("t-live-lines").expect("sink");
        sink.push(LiveStream::Stdout, b"hello\nwor");
        sink.push(LiveStream::Stderr, b"oops\n");
        let first = read_live("t-live-lines", 0, 0).await;
        assert_eq!(
            texts(&first),
            [
                (LiveStream::Stdout, "hello\n"),
                (LiveStream::Stderr, "oops\n")
            ]
        );
        assert!(!first.done);
        drop(sink);
        let rest = read_live("t-live-lines", first.cursor, 0).await;
        assert_eq!(texts(&rest), [(LiveStream::Stdout, "wor")]);
        assert!(rest.done);
    }

    #[tokio::test]
    async fn multibyte_output_is_not_split_mid_character() {
        let sink = LiveSink::open("t-live-utf8").expect("sink");
        let bytes = "中文\n".as_bytes();
        sink.push(LiveStream::Stdout, &bytes[..2]);
        sink.push(LiveStream::Stdout, &bytes[2..]);
        let chunk = read_live("t-live-utf8", 0, 0).await;
        assert_eq!(texts(&chunk), [(LiveStream::Stdout, "中文\n")]);
    }

    #[tokio::test]
    async fn waiting_reader_wakes_on_new_output() {
        let sink = LiveSink::open("t-live-wait").expect("sink");
        let reader = tokio::spawn(async { read_live("t-live-wait", 0, 1500).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        sink.push(LiveStream::Stdout, b"ready\n");
        let chunk = reader.await.expect("join");
        assert_eq!(texts(&chunk), [(LiveStream::Stdout, "ready\n")]);
    }

    #[tokio::test]
    async fn oldest_segments_are_dropped_past_the_cap() {
        let sink = LiveSink::open("t-live-cap").expect("sink");
        let line = format!("{}\n", "x".repeat(1023));
        for _ in 0..(LIVE_BUFFER_MAX_BYTES / 1024 + 8) {
            sink.push(LiveStream::Stdout, line.as_bytes());
        }
        let chunk = read_live("t-live-cap", 0, 0).await;
        assert!(chunk.dropped_before);
        let kept: usize = chunk.segments.iter().map(|s| s.text.len()).sum();
        assert!(kept <= LIVE_BUFFER_MAX_BYTES);
    }

    #[tokio::test]
    async fn unknown_id_reports_not_found() {
        let chunk = read_live("t-live-missing", 0, 0).await;
        assert!(!chunk.found);
    }
}
