//! host.log 的非阻塞写入。
//!
//! 旧实现每条 tracing 事件都在调用线程上 `create_dir_all` + 查大小 + 打开 + 写 + 关闭；
//! 主线程（窗口消息回调）和 tokio worker 都会被拖住，Win10 上 Defender 还会对每次
//! CreateFile/CloseHandle 做实时扫描，对话时 10+ 行/秒足以让窗口顿挫。现在调用方只把
//! 字节投进有界队列，由单个后台线程持有常驻文件句柄写盘并负责轮转。
//!
//! 同一个日志目录可能有别的宿主进程也在写（被单实例转交后马上退出的第二次启动、终端版内嵌宿主等）。别的进程轮转时会把 host.log
//! 改名成 host.log.1，本进程手里的句柄就跟着指向 .1，新的 host.log 一直是空的（知识库实测 D5）。
//! 所以写线程每隔 [`HOST_LOG_REOPEN_CHECK`] 核对一次路径：文件没了、或比自己写过的还短（已不是同一个
//! 文件）就重开；别人追加过则按实际大小计数，轮转阈值才准。

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use tracing_subscriber::fmt::MakeWriter;

const HOST_LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
pub(crate) const HOST_LOG_FILE: &str = "host.log";
pub(crate) const HOST_LOG_ROTATED_FILE: &str = "host.log.1";
/// 队列满说明磁盘长时间写不动；此时丢日志好过把调用线程阻塞住。
const HOST_LOG_QUEUE_CAPACITY: usize = 4096;
const HOST_LOG_WRITER_THREAD: &str = "host-log-writer";
/// 核对 host.log 是否还是自己手里那个文件的间隔：一次只取属性、不读写，不按条做。Windows 上
/// `metadata()` 会短暂打开句柄取大小，拿到的是实际大小；目录项里的大小在别人开着句柄时会滞后。
const HOST_LOG_REOPEN_CHECK: Duration = Duration::from_secs(1);

static HOST_LOG_QUEUE: OnceLock<SyncSender<Vec<u8>>> = OnceLock::new();
static DROPPED_LINES: AtomicU64 = AtomicU64::new(0);
/// 日志是否同时写到 stderr。终端版内嵌宿主关掉：那时 stderr 就是用户正在用的终端。
static ECHO_STDERR: AtomicBool = AtomicBool::new(true);

/// 不再把日志回显到 stderr，只写 host.log。
pub(crate) fn silence_stderr() {
    ECHO_STDERR.store(false, Ordering::SeqCst);
}

fn echo_stderr(buf: &[u8]) {
    if ECHO_STDERR.load(Ordering::Relaxed) {
        let _ = io::stderr().write_all(buf);
    }
}

/// 启动后台写线程；重复调用只保留第一次。
pub(super) fn start(log_dir: PathBuf) {
    if HOST_LOG_QUEUE.get().is_some() {
        return;
    }
    let (tx, rx) = sync_channel::<Vec<u8>>(HOST_LOG_QUEUE_CAPACITY);
    if HOST_LOG_QUEUE.set(tx).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name(HOST_LOG_WRITER_THREAD.to_string())
        .spawn(move || run_writer(&log_dir, rx));
}

fn run_writer(log_dir: &Path, rx: Receiver<Vec<u8>>) {
    let mut sink =
        RotatingFile::new(log_dir, HOST_LOG_MAX_BYTES).check_every(HOST_LOG_REOPEN_CHECK);
    while let Ok(buf) = rx.recv() {
        echo_stderr(&buf);
        let dropped = DROPPED_LINES.swap(0, Ordering::Relaxed);
        if dropped > 0 {
            sink.write(format!("[host-log] queue full, dropped {dropped} entries\n").as_bytes());
        }
        sink.write(&buf);
    }
}

/// 常驻句柄 + 按字节数轮转（只留一份 `.1`）。
pub(super) struct RotatingFile {
    dir: PathBuf,
    max_bytes: u64,
    file: Option<File>,
    /// 路径上这个文件至少有多少字节：打开时的大小加上本进程写进去的。
    written: u64,
    /// `None` 表示不核对（单测的默认值）。
    check_every: Option<Duration>,
    last_check: Option<Instant>,
}

impl RotatingFile {
    pub(super) fn new(dir: &Path, max_bytes: u64) -> Self {
        Self {
            dir: dir.to_path_buf(),
            max_bytes,
            file: None,
            written: 0,
            check_every: None,
            last_check: None,
        }
    }

    pub(super) fn check_every(mut self, interval: Duration) -> Self {
        self.check_every = Some(interval);
        self
    }

    pub(super) fn write(&mut self, buf: &[u8]) {
        if self.file.is_none() {
            self.open();
        } else {
            self.reopen_if_moved();
        }
        if self.written > self.max_bytes {
            self.rotate();
        }
        if let Some(file) = self.file.as_mut() {
            if file.write_all(buf).is_ok() {
                self.written += buf.len() as u64;
            } else {
                // 句柄失效（目录被删、磁盘满）时下次写入重开，不在这里死循环。
                self.file = None;
            }
        }
    }

    /// 路径上的 host.log 不再是手里的文件时重开。手里的文件只会变长，所以路径上的文件比
    /// `written` 短（或没了）就说明它被别的进程轮转走了。
    fn reopen_if_moved(&mut self) {
        let Some(interval) = self.check_every else {
            return;
        };
        let now = Instant::now();
        if self
            .last_check
            .is_some_and(|at| now.duration_since(at) < interval)
        {
            return;
        }
        self.last_check = Some(now);
        match self.dir.join(HOST_LOG_FILE).metadata() {
            Ok(meta) if meta.len() >= self.written => self.written = meta.len(),
            _ => self.open(),
        }
    }

    fn open(&mut self) {
        let _ = std::fs::create_dir_all(&self.dir);
        let path = self.dir.join(HOST_LOG_FILE);
        self.written = path.metadata().map(|m| m.len()).unwrap_or(0);
        self.file = OpenOptions::new().create(true).append(true).open(path).ok();
        self.last_check = Some(Instant::now());
    }

    fn rotate(&mut self) {
        self.file = None;
        let path = self.dir.join(HOST_LOG_FILE);
        let rotated = self.dir.join(HOST_LOG_ROTATED_FILE);
        let _ = std::fs::remove_file(&rotated);
        let _ = std::fs::rename(&path, &rotated);
        self.open();
    }
}

#[derive(Clone, Default)]
pub(super) struct HostLogMakeWriter;

impl<'a> MakeWriter<'a> for HostLogMakeWriter {
    type Writer = HostLogWriter;

    fn make_writer(&'a self) -> Self::Writer {
        HostLogWriter
    }
}

pub(super) struct HostLogWriter;

impl Write for HostLogWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Ok(s) = std::str::from_utf8(buf) {
            for line in s.lines() {
                super::push_recent_log(line.to_string());
            }
        }
        match HOST_LOG_QUEUE.get() {
            Some(tx) => {
                if let Err(TrySendError::Full(_)) = tx.try_send(buf.to_vec()) {
                    DROPPED_LINES.fetch_add(1, Ordering::Relaxed);
                }
            }
            None => echo_stderr(buf),
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotating_file_keeps_one_rotated_copy_after_limit() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut sink = RotatingFile::new(dir.path(), 8);
        sink.write(b"0123456789\n");
        sink.write(b"second\n");
        let current = std::fs::read_to_string(dir.path().join(HOST_LOG_FILE)).unwrap();
        let rotated = std::fs::read_to_string(dir.path().join(HOST_LOG_ROTATED_FILE)).unwrap();
        assert_eq!(rotated, "0123456789\n");
        assert_eq!(current, "second\n");
    }

    #[test]
    fn rotating_file_appends_to_existing_log_without_reopening_per_write() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join(HOST_LOG_FILE), "old\n").unwrap();
        let mut sink = RotatingFile::new(dir.path(), 1024);
        sink.write(b"a\n");
        sink.write(b"b\n");
        assert_eq!(sink.written, 8);
        let current = std::fs::read_to_string(dir.path().join(HOST_LOG_FILE)).unwrap();
        assert_eq!(current, "old\na\nb\n");
    }

    #[test]
    fn reopens_when_another_process_rotated_the_log_away() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut sink = RotatingFile::new(dir.path(), 1024).check_every(Duration::ZERO);
        sink.write(b"before\n");
        // 别的进程轮转：把 host.log 改名走，再建一个空的。
        let path = dir.path().join(HOST_LOG_FILE);
        let rotated = dir.path().join(HOST_LOG_ROTATED_FILE);
        std::fs::rename(&path, &rotated).unwrap();
        std::fs::write(&path, "").unwrap();
        sink.write(b"after\n");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "after\n");
        assert_eq!(std::fs::read_to_string(&rotated).unwrap(), "before\n");
    }

    #[test]
    fn reopens_when_the_log_was_deleted() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut sink = RotatingFile::new(dir.path(), 1024).check_every(Duration::ZERO);
        sink.write(b"one\n");
        let path = dir.path().join(HOST_LOG_FILE);
        let moved = dir.path().join("moved.log");
        std::fs::rename(&path, &moved).unwrap();
        sink.write(b"two\n");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two\n");
    }

    #[test]
    fn counts_bytes_other_writers_appended_toward_rotation() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut sink = RotatingFile::new(dir.path(), 1024).check_every(Duration::ZERO);
        sink.write(b"mine\n");
        let path = dir.path().join(HOST_LOG_FILE);
        let mut other = OpenOptions::new().append(true).open(&path).unwrap();
        other.write_all(b"theirs\n").unwrap();
        drop(other);
        sink.write(b"again\n");
        assert_eq!(sink.written, 18);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "mine\ntheirs\nagain\n"
        );
    }
}
