//! Agent 写文本时按原文件主导换行统一新内容，避免 CRLF 文件被插入 LF 文本后变成混合换行
//! （编辑器打开即把换行统一掉并判脏，之后"从磁盘重新加载"一直跳过该标签）。
//!
//! 只认两种换行：`\n` 前恰好一个 `\r` 为 CRLF，前面没有 `\r` 为 LF。`\n` 前有两个及以上
//! `\r`（如 `\r\r\n`）属异常序列，统计时按 CRLF 计、改写时原样保留；孤立的 `\r` 不算换行。
//! UTF-8 与 GBK 中 `\r`、`\n` 都只以单字节 ASCII 出现（GBK 尾字节不低于 0x40），
//! 因此直接按字节统计即可。

use std::borrow::Cow;
use std::io::{self, Read};
use std::path::Path;

use super::text_encoding_stream::ENCODING_DETECT_CHUNK_BYTES;

/// 回车字节。
const CR_BYTE: u8 = b'\r';
/// 换行字节。
const LF_BYTE: u8 = b'\n';
/// Windows 换行。
pub(crate) const CRLF: &str = "\r\n";
/// Unix 换行。
pub(crate) const LF: &str = "\n";
/// 规范 CRLF 换行里 `\n` 前恰好的 `\r` 个数。
const CRLF_CR_RUN: usize = 1;
/// 裸 LF 换行里 `\n` 前的 `\r` 个数。
const LF_CR_RUN: usize = 0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LineEnding {
    Lf,
    Crlf,
}

/// 换行统计；`prev_cr` 让统计可以跨块进行。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LineEndingStats {
    pub(crate) crlf: usize,
    pub(crate) lf: usize,
    prev_cr: bool,
}

impl LineEndingStats {
    pub(crate) fn of(bytes: &[u8]) -> Self {
        let mut stats = Self::default();
        stats.feed(bytes);
        stats
    }

    pub(crate) fn feed(&mut self, chunk: &[u8]) {
        for &byte in chunk {
            if byte == LF_BYTE {
                if self.prev_cr {
                    self.crlf += 1;
                } else {
                    self.lf += 1;
                }
            }
            self.prev_cr = byte == CR_BYTE;
        }
    }

    /// 多数者胜；数量相同（含都为 0）返回 `None`，表示不改动新内容。
    pub(crate) fn dominant(&self) -> Option<LineEnding> {
        match self.crlf.cmp(&self.lf) {
            std::cmp::Ordering::Greater => Some(LineEnding::Crlf),
            std::cmp::Ordering::Less => Some(LineEnding::Lf),
            std::cmp::Ordering::Equal => None,
        }
    }
}

/// 流式统计本地文件换行（大文件路径用），内存恒定。
pub(crate) fn scan_file_line_endings(path: &Path) -> io::Result<LineEndingStats> {
    let mut file = std::fs::File::open(path)?;
    let mut buf = vec![0u8; ENCODING_DETECT_CHUNK_BYTES];
    let mut stats = LineEndingStats::default();
    loop {
        let read = match file.read(&mut buf) {
            Ok(0) => return Ok(stats),
            Ok(read) => read,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        stats.feed(&buf[..read]);
    }
}

/// 把 `content` 的换行统一成 `target`：CRLF 目标只给裸 `\n` 补 `\r`（已是 CRLF 的不重复
/// 转换），LF 目标只去掉恰好一个 `\r` 的 CRLF；异常序列与孤立 `\r` 原样保留。
pub(crate) fn normalize_line_endings(content: &str, target: LineEnding) -> Cow<'_, str> {
    let bytes = content.as_bytes();
    let mut out: Option<String> = None;
    let mut seg_start = 0;
    for (index, &byte) in bytes.iter().enumerate() {
        if byte != LF_BYTE {
            continue;
        }
        let cr_run = bytes[seg_start..index]
            .iter()
            .rev()
            .take_while(|&&b| b == CR_BYTE)
            .count();
        // 切点都落在 ASCII 字节上，必然是字符边界。
        let replacement = match (target, cr_run) {
            (LineEnding::Crlf, LF_CR_RUN) => Some((index, CRLF)),
            (LineEnding::Lf, CRLF_CR_RUN) => Some((index - CRLF_CR_RUN, LF)),
            _ => None,
        };
        if let Some((cut, ending)) = replacement {
            let buf = out.get_or_insert_with(|| String::with_capacity(content.len()));
            buf.push_str(&content[seg_start..cut]);
            buf.push_str(ending);
            seg_start = index + LF.len();
        }
    }
    match out {
        Some(mut buf) => {
            buf.push_str(&content[seg_start..]);
            Cow::Owned(buf)
        }
        None => Cow::Borrowed(content),
    }
}

/// 按原文件换行统计对齐新内容；`stats` 为 `None`（新文件 / 二进制）或无主导换行时原样返回。
pub(crate) fn align_line_endings(stats: Option<LineEndingStats>, content: &str) -> Cow<'_, str> {
    match stats.and_then(|stats| stats.dominant()) {
        Some(target) => normalize_line_endings(content, target),
        None => Cow::Borrowed(content),
    }
}

#[cfg(test)]
#[path = "line_ending_tests.rs"]
mod tests;
