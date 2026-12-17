//! 写回编码的流式判定：逐块校验整个旧文件，内存恒定，不把旧文件读进内存。
//!
//! 结果与对整份字节调用 [`super::text_encoding::decode_text`] 完全一致：整份是合法
//! UTF-8（含 NUL 也算）即 UTF-8；否则含 NUL 视为二进制；再否则按 GBK 严格解码。
//! 第一遍只校验 UTF-8，失败后回到开头，第二遍同时查 NUL 与 GBK。只看开头一段不可行：
//! 前 64 KB 纯 ASCII、后面才有中文的 GBK 文件会被误判成 UTF-8。
//!
//! 同步（本地文件）与异步（SFTP 句柄）共用 [`EncodingDetector`] 喂块状态机。

use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use encoding_rs::{Decoder, DecoderResult};
use russh_sftp::client::SftpSession;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeek, AsyncSeekExt, AsyncWriteExt};

use super::line_ending::{align_line_endings, scan_file_line_endings, LineEndingStats};
use super::text_encoding::{
    encode_for_local_agent, encode_like_existing, encode_text, TextEncoding,
};

/// 流式判定每次读入的块大小。
pub(crate) const ENCODING_DETECT_CHUNK_BYTES: usize = 64 * 1024;
/// Agent 写文本时，旧文件不超过该值才整份读入（编码判定 + 增删行统计）；更大只流式判定编码。
pub(crate) const LINE_STATS_MAX_BYTES: u64 = 16 * 1024 * 1024;
/// GBK 校验输出的复用缓冲容量；解码结果只用于校验，写满即清空。
const GBK_SCRATCH_BYTES: usize = 16 * 1024;
/// UTF-8 单字符最大字节数，跨块残留不会超过它。
const UTF8_MAX_CHAR_BYTES: usize = 4;

/// UTF-8 分块校验：块尾不完整的字符带到下一块补齐。
struct Utf8Stream {
    carry: [u8; UTF8_MAX_CHAR_BYTES],
    carry_len: usize,
}

impl Utf8Stream {
    fn new() -> Self {
        Self {
            carry: [0; UTF8_MAX_CHAR_BYTES],
            carry_len: 0,
        }
    }

    /// 喂入下一块；遇到非法序列返回 `false`。
    fn feed(&mut self, mut chunk: &[u8]) -> bool {
        while self.carry_len > 0 {
            let Some((&byte, rest)) = chunk.split_first() else {
                return true;
            };
            chunk = rest;
            self.carry[self.carry_len] = byte;
            self.carry_len += 1;
            match std::str::from_utf8(&self.carry[..self.carry_len]) {
                Ok(_) => self.carry_len = 0,
                Err(e) if e.error_len().is_none() && self.carry_len < UTF8_MAX_CHAR_BYTES => {}
                Err(_) => return false,
            }
        }
        match std::str::from_utf8(chunk) {
            Ok(_) => true,
            Err(e) if e.error_len().is_none() => {
                let tail = &chunk[e.valid_up_to()..];
                self.carry[..tail.len()].copy_from_slice(tail);
                self.carry_len = tail.len();
                true
            }
            Err(_) => false,
        }
    }

    /// 文件结束：仍有残留说明最后一个字符不完整。
    fn finish(&self) -> bool {
        self.carry_len == 0
    }
}

/// GBK 流式严格解码校验（不处理 BOM，与 `decode_text` 一致）。
struct GbkStream {
    decoder: Decoder,
    scratch: String,
}

impl GbkStream {
    fn new() -> Self {
        Self {
            decoder: encoding_rs::GBK.new_decoder_without_bom_handling(),
            scratch: String::with_capacity(GBK_SCRATCH_BYTES),
        }
    }

    /// 含 NUL 的多半是二进制或 UTF-16，与 `decode_text` 一样不冒认 GBK。
    fn feed(&mut self, chunk: &[u8]) -> bool {
        !chunk.contains(&0) && self.decode(chunk, false)
    }

    /// 文件结束：末尾悬空的首字节在 `last=true` 时报 Malformed。
    fn finish(&mut self) -> bool {
        self.decode(&[], true)
    }

    fn decode(&mut self, mut src: &[u8], last: bool) -> bool {
        loop {
            let (result, read) =
                self.decoder
                    .decode_to_string_without_replacement(src, &mut self.scratch, last);
            src = &src[read..];
            self.scratch.clear();
            match result {
                DecoderResult::InputEmpty => return true,
                DecoderResult::OutputFull => {}
                DecoderResult::Malformed(..) => return false,
            }
        }
    }
}

/// 喂块后驱动方要做的事。
enum DetectStep {
    Continue,
    /// UTF-8 不成立，回到文件开头做 GBK 遍。
    Rewind,
    Done(Option<TextEncoding>),
}

/// 两遍判定的状态机；`gbk` 为 `Some` 表示已进入第二遍。
struct EncodingDetector {
    utf8: Utf8Stream,
    gbk: Option<GbkStream>,
}

impl EncodingDetector {
    fn new() -> Self {
        Self {
            utf8: Utf8Stream::new(),
            gbk: None,
        }
    }

    fn feed(&mut self, chunk: &[u8]) -> DetectStep {
        if let Some(gbk) = self.gbk.as_mut() {
            return if gbk.feed(chunk) {
                DetectStep::Continue
            } else {
                DetectStep::Done(None)
            };
        }
        if self.utf8.feed(chunk) {
            DetectStep::Continue
        } else {
            self.start_gbk_pass()
        }
    }

    fn finish(&mut self) -> DetectStep {
        if let Some(gbk) = self.gbk.as_mut() {
            return DetectStep::Done(gbk.finish().then_some(TextEncoding::Gbk));
        }
        if self.utf8.finish() {
            DetectStep::Done(Some(TextEncoding::Utf8))
        } else {
            self.start_gbk_pass()
        }
    }

    fn start_gbk_pass(&mut self) -> DetectStep {
        self.gbk = Some(GbkStream::new());
        DetectStep::Rewind
    }
}

/// 从头流式判定 `reader` 全部内容的编码；结果与整份调用 `decode_text` 一致。
pub(crate) fn detect_encoding_streaming<R: Read + Seek>(
    reader: &mut R,
) -> io::Result<Option<TextEncoding>> {
    detect_sync(reader, ENCODING_DETECT_CHUNK_BYTES)
}

fn detect_sync<R: Read + Seek>(
    reader: &mut R,
    chunk_bytes: usize,
) -> io::Result<Option<TextEncoding>> {
    Seek::seek(&mut *reader, SeekFrom::Start(0))?;
    let mut buf = vec![0u8; chunk_bytes];
    let mut detector = EncodingDetector::new();
    loop {
        let read = match Read::read(&mut *reader, &mut buf) {
            Ok(read) => read,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        let step = if read == 0 {
            detector.finish()
        } else {
            detector.feed(&buf[..read])
        };
        match step {
            DetectStep::Continue => {}
            DetectStep::Rewind => {
                Seek::seek(&mut *reader, SeekFrom::Start(0))?;
            }
            DetectStep::Done(found) => return Ok(found),
        }
    }
}

/// [`detect_encoding_streaming`] 的异步版（SFTP 文件句柄等）。
async fn detect_async<R: AsyncRead + AsyncSeek + Unpin>(
    reader: &mut R,
    chunk_bytes: usize,
) -> io::Result<Option<TextEncoding>> {
    AsyncSeekExt::seek(&mut *reader, SeekFrom::Start(0)).await?;
    let mut buf = vec![0u8; chunk_bytes];
    let mut detector = EncodingDetector::new();
    loop {
        let read = AsyncReadExt::read(&mut *reader, &mut buf).await?;
        let step = if read == 0 {
            detector.finish()
        } else {
            detector.feed(&buf[..read])
        };
        match step {
            DetectStep::Continue => {}
            DetectStep::Rewind => {
                AsyncSeekExt::seek(&mut *reader, SeekFrom::Start(0)).await?;
            }
            DetectStep::Done(found) => return Ok(found),
        }
    }
}

/// 流式判定远端文件编码，没有大小上限（修复大于 `SFTP_READ_MAX_BYTES` 的远端 GBK 文件
/// 因整读失败被按 UTF-8 写回）。
pub(crate) async fn detect_remote_encoding(
    sftp: &SftpSession,
    path: &str,
) -> io::Result<Option<TextEncoding>> {
    // 与 `remote::sftp::read_bytes` 一样显式 shutdown：靠 File Drop 的 `close_nowait`
    // 关句柄时 russh-sftp 客户端 handle 计数不回退，多次后 `Handle limit reached`。
    let mut file = sftp
        .open(path)
        .await
        .map_err(|e| io::Error::other(e.to_string()))?;
    let detected = detect_async(&mut file, ENCODING_DETECT_CHUNK_BYTES).await;
    if let Err(e) = AsyncWriteExt::shutdown(&mut file).await {
        // 判定已完成，关闭失败不影响写回编码，只记录。
        tracing::warn!("detect remote encoding: close failed: {e}");
    }
    detected
}

/// 按探测结果编码；探测不到（不存在、IO 错误、无法识别）按 UTF-8，同 `encode_like_existing`。
pub(crate) fn encode_as_detected(
    detected: Option<TextEncoding>,
    content: &str,
) -> Result<Vec<u8>, String> {
    encode_text(content, detected.unwrap_or(TextEncoding::Utf8))
}

fn detect_file_encoding(path: &Path) -> Option<TextEncoding> {
    std::fs::File::open(path)
        .and_then(|mut file| detect_encoding_streaming(&mut file))
        .ok()
        .flatten()
}

/// 按本地文件 `path` 现有编码编码新内容，不把旧文件读进内存。
pub(crate) fn encode_like_existing_file(path: &Path, content: &str) -> Result<Vec<u8>, String> {
    encode_as_detected(detect_file_encoding(path), content)
}

/// Agent 文本写入的编码结果；`before` 为写前内容（不存在时为空），`None` 表示跳过行统计。
pub(crate) struct AgentTextWrite {
    pub(crate) bytes: Vec<u8>,
    pub(crate) before: Option<Vec<u8>>,
}

/// 大文件：流式判定编码；是文本（UTF-8 / GBK）才再流式统计换行，二进制不统计。
fn detect_large_file(path: &Path) -> (Option<TextEncoding>, Option<LineEndingStats>) {
    let detected = detect_file_encoding(path);
    let stats = detected.and_then(|_| scan_file_line_endings(path).ok());
    (detected, stats)
}

/// 旧文件不超过 [`LINE_STATS_MAX_BYTES`] 时整读（编码判定 + 行统计用的旧内容）；
/// 更大时只在阻塞线程上流式判定编码与换行。
///
/// 已存在的文本文件按其主导换行统一新内容（见 [`super::line_ending`]）；新文件、二进制
/// 原文件原样写入；PowerShell 脚本按 [`encode_for_local_agent`] 补 BOM。SSH 远程写走
/// `file_remote::write_text`，不经过这里。
pub(crate) async fn encode_for_agent_write(
    path: &str,
    content: &str,
) -> Result<AgentTextWrite, String> {
    let size = tokio::fs::metadata(path).await.map(|meta| meta.len());
    if size.is_ok_and(|len| len > LINE_STATS_MAX_BYTES) {
        let owned = PathBuf::from(path);
        let (detected, stats) = tokio::task::spawn_blocking(move || detect_large_file(&owned))
            .await
            .unwrap_or_default();
        let aligned = align_line_endings(stats, content);
        let encoding = detected.unwrap_or(TextEncoding::Utf8);
        return Ok(AgentTextWrite {
            bytes: encode_for_local_agent(Path::new(path), &aligned, encoding)?,
            before: None,
        });
    }
    let existing = tokio::fs::read(path).await.ok();
    let bytes = encode_for_existing(Path::new(path), existing.as_deref(), content)?;
    let before = Some(existing.unwrap_or_default());
    Ok(AgentTextWrite { bytes, before })
}

/// 按旧字节（不存在为 `None`）的编码与主导换行编码新内容。旧内容识别不出文本编码（二进制、
/// UTF-16 等含 NUL 的）就不动换行；编码仍交给 `encode_like_existing`，行为不变。
fn encode_for_existing(
    path: &Path,
    existing: Option<&[u8]>,
    content: &str,
) -> Result<Vec<u8>, String> {
    let stats = existing
        .filter(|bytes| is_text(bytes))
        .map(LineEndingStats::of);
    let aligned = align_line_endings(stats, content);
    encode_like_existing(path, existing, &aligned)
}

/// 与 `decode_text(bytes).is_some()` 等价，但流式校验、不复制整份内容。
fn is_text(bytes: &[u8]) -> bool {
    detect_encoding_streaming(&mut io::Cursor::new(bytes)).is_ok_and(|found| found.is_some())
}

#[cfg(test)]
#[path = "text_encoding_stream_tests.rs"]
mod tests;
