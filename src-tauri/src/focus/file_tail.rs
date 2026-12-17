//! 日志文件的增量读取：本机文件每秒按路径重开一次读新增的部分，远端文件给出 `tail` 命令。
//!
//! - 第一次从文件末尾开始，不回放旧日志；
//! - 文件被轮转（创建时间变了）或截断（比上次读到的位置还短）时从新文件开头读；
//! - 每秒最多读 [`MAX_BYTES_PER_TICK`]，写得更快时跳到最新处，把跳过的字节数报给调用方；
//! - 只收到最后一个换行为止，半行留到下次，免得把一个多字节字符切开。
//!
//! Rust 在 Windows 上打开文件默认允许别人同时读写删除，不会锁住写日志的进程。

use super::log_scan::{truncate, LINE_MAX_CHARS};
use crate::remote::exec::quote_posix;
use std::fs::{File, Metadata};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// 每个文件每秒最多处理这么多新增内容。
pub const MAX_BYTES_PER_TICK: u64 = 2 * 1024 * 1024;
/// 试读 / 缩略图从文件末尾往前读这么多。
const PEEK_BYTES: u64 = 64 * 1024;

/// 一次读到的新增内容。
pub struct Chunk {
    pub text: String,
    /// 读不过来跳过的字节数。
    pub skipped_bytes: u64,
    /// 文件换了一个（轮转 / 截断），从新文件开头读的。
    pub restarted: bool,
}

pub struct LocalTail {
    path: PathBuf,
    offset: u64,
    identity: Option<SystemTime>,
}

fn identity(meta: &Metadata) -> Option<SystemTime> {
    meta.created().ok()
}

fn regular_file(path: &Path) -> io::Result<Metadata> {
    let meta = std::fs::metadata(path)?;
    if meta.is_file() {
        Ok(meta)
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "这不是一个文件",
        ))
    }
}

impl LocalTail {
    /// 从文件当前末尾开始跟读。
    pub fn at_end(path: &Path) -> io::Result<Self> {
        let meta = regular_file(path)?;
        Ok(Self {
            path: path.to_owned(),
            offset: meta.len(),
            identity: identity(&meta),
        })
    }

    /// 读上次之后新增的完整行。文件暂时不在（轮转的间隙）返回 `Ok(None)`。
    pub fn read_new(&mut self, cap: u64) -> io::Result<Option<Chunk>> {
        let mut file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let meta = file.metadata()?;
        let len = meta.len();
        let id = identity(&meta);
        let restarted = id != self.identity || len < self.offset;
        if restarted {
            self.identity = id;
            self.offset = 0;
        }
        let available = len - self.offset;
        let mut skipped = 0;
        if available > cap {
            skipped = available - cap;
            self.offset = len - cap;
        }
        let want = available.min(cap);
        let mut buf = Vec::with_capacity(want as usize);
        if want > 0 {
            file.seek(SeekFrom::Start(self.offset))?;
            file.take(want).read_to_end(&mut buf)?;
        }
        let (start, end) = complete_lines(&buf, skipped > 0, cap);
        self.offset += end as u64;
        Ok(Some(Chunk {
            text: String::from_utf8_lossy(&buf[start..end]).into_owned(),
            skipped_bytes: skipped + start as u64,
            restarted,
        }))
    }
}

/// 要收下的 `[start, end)`：跳过过的话第一行是半行，丢掉；只收到最后一个换行，读满上限还没
/// 换行就整段收下（不换行的超长输出）。
fn complete_lines(buf: &[u8], skipped: bool, cap: u64) -> (usize, usize) {
    let start = if skipped {
        buf.iter()
            .position(|b| *b == b'\n')
            .map_or(buf.len(), |i| i + 1)
    } else {
        0
    };
    let end = match buf.iter().rposition(|b| *b == b'\n') {
        Some(i) if i >= start => i + 1,
        _ if buf.len() as u64 >= cap => buf.len(),
        _ => start,
    };
    (start, end)
}

/// 最后 `lines` 行，每行截断。
pub fn last_lines(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.trim_end().lines().collect();
    let start = all.len().saturating_sub(lines.max(1));
    all[start..]
        .iter()
        .map(|line| truncate(line.trim_end(), LINE_MAX_CHARS))
        .collect::<Vec<_>>()
        .join("\n")
}

/// 本机文件最后几行（未脱敏）。
pub fn peek_local(path: &Path, lines: usize) -> io::Result<String> {
    let len = regular_file(path)?.len();
    let start = len.saturating_sub(PEEK_BYTES);
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    file.take(PEEK_BYTES).read_to_end(&mut buf)?;
    let text = String::from_utf8_lossy(&buf);
    let text = match (start > 0, text.find('\n')) {
        (true, Some(i)) => &text[i + 1..],
        _ => &text[..],
    };
    Ok(last_lines(text, lines))
}

/// 远端跟读：只要之后新写的行，文件轮转后跟着新文件走。`exec` 让关掉通道时 tail 跟着退出。
pub fn remote_tail_command(path: &str) -> String {
    format!("exec tail -n 0 -F -- {}", quote_posix(path))
}

pub fn remote_peek_command(path: &str, lines: usize) -> String {
    format!("tail -n {} -- {}", lines.max(1), quote_posix(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn append(path: &Path, text: &str) {
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(path)
            .unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    #[test]
    fn starts_at_the_end_and_reads_only_new_complete_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.log");
        append(&path, "old line\n");
        let mut tail = LocalTail::at_end(&path).unwrap();
        append(&path, "new 1\nnew 2\nhal");
        let chunk = tail.read_new(MAX_BYTES_PER_TICK).unwrap().unwrap();
        assert_eq!(chunk.text, "new 1\nnew 2\n");
        append(&path, "f\n");
        assert_eq!(
            tail.read_new(MAX_BYTES_PER_TICK).unwrap().unwrap().text,
            "half\n"
        );
    }

    #[test]
    fn truncation_restarts_from_the_top() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.log");
        append(&path, "aaaaaaaaaaaaaaaaaaaa\n");
        let mut tail = LocalTail::at_end(&path).unwrap();
        std::fs::write(&path, "fresh\n").unwrap();
        let chunk = tail.read_new(MAX_BYTES_PER_TICK).unwrap().unwrap();
        assert!(chunk.restarted);
        assert_eq!(chunk.text, "fresh\n");
    }

    #[test]
    fn over_the_cap_skips_to_the_latest_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.log");
        std::fs::write(&path, "").unwrap();
        let mut tail = LocalTail::at_end(&path).unwrap();
        append(&path, "line one\nline two\nline three\n");
        let chunk = tail.read_new(16).unwrap().unwrap();
        assert_eq!(chunk.text, "line three\n");
        assert_eq!(chunk.skipped_bytes, 18);
    }

    #[test]
    fn missing_file_waits_instead_of_failing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.log");
        append(&path, "x\n");
        let mut tail = LocalTail::at_end(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert!(tail.read_new(MAX_BYTES_PER_TICK).unwrap().is_none());
    }

    #[test]
    fn peek_returns_the_last_lines_and_rejects_folders() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.log");
        append(&path, "a\nb\nc\n");
        assert_eq!(peek_local(&path, 2).unwrap(), "b\nc");
        assert!(peek_local(dir.path(), 2).is_err());
        assert!(LocalTail::at_end(dir.path()).is_err());
    }

    #[test]
    fn remote_commands_quote_the_path() {
        assert_eq!(
            remote_tail_command("/var/log/it's.log"),
            r"exec tail -n 0 -F -- '/var/log/it'\''s.log'"
        );
        assert_eq!(remote_peek_command("/a b", 6), "tail -n 6 -- '/a b'");
    }
}
