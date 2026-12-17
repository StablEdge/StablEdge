//! CDP 传输层：把「一条条 JSON 文本消息的收发」从具体通道里抽出来。
//!
//! [`super::cdp::CdpClient`] 只认 [`TransportChannels`]：往 `outgoing` 塞一条消息就是发一条，
//! `incoming` 吐出一条就是收到一条，`incoming` 关闭即连接断开。目前唯一的实现是
//! [`super::pipe::PipeTransport`]（`--remote-debugging-pipe`），不再有任何 TCP 调试端口。
//!
//! 管道报文格式（Chromium `devtools_pipe_handler.cc` 的 ASCIIZ 模式）：每条 JSON 消息后跟
//! 一个 `\0`。JSON 序列化会把字符串里的 NUL 转义成 `\u0000`，所以 `\0` 只会出现在消息边界。

use tokio::sync::mpsc;

/// 消息分隔符。
pub const FRAME_DELIMITER: u8 = 0;
/// 单条入站消息的上限。整页截图的 base64 可达数十 MB，留足余量；超过即视为对端失控。
pub const MAX_FRAME_BYTES: usize = 256 * 1024 * 1024;

/// 一条已建立连接的两个方向。
#[derive(Debug)]
pub struct TransportChannels {
    /// 出站消息（不含分隔符）。所有发送端 drop 后传输层关闭写方向。
    pub outgoing: mpsc::UnboundedSender<String>,
    /// 入站消息（已去掉分隔符）。返回 `None` 表示连接已断开。
    pub incoming: mpsc::UnboundedReceiver<String>,
}

/// 能承载 CDP 消息的传输。
pub trait CdpTransport: Send + 'static {
    /// 启动收发并交出消息通道。
    fn open(self) -> TransportChannels;
}

/// 入站字节流超限：没有分隔符的数据已经超过 [`MAX_FRAME_BYTES`]。
#[derive(Debug, PartialEq, Eq)]
pub struct FrameTooLarge {
    pub buffered: usize,
}

impl std::fmt::Display for FrameTooLarge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "CDP frame exceeds {MAX_FRAME_BYTES} bytes without a delimiter ({} buffered)",
            self.buffered
        )
    }
}

/// 把一条消息编码成管道帧（消息 + `\0`）。
pub fn encode_frame(message: &str) -> Vec<u8> {
    let mut frame = Vec::with_capacity(message.len() + 1);
    frame.extend_from_slice(message.as_bytes());
    frame.push(FRAME_DELIMITER);
    frame
}

/// `\0` 分隔的流式解码器：处理半包（一条消息分多次到达）与粘包（一次到达多条）。
#[derive(Debug)]
pub struct FrameDecoder {
    buffer: Vec<u8>,
    /// `buffer` 里已确认不含分隔符的前缀长度，避免大消息分块到达时反复从头扫描。
    scanned: usize,
    limit: usize,
}

impl Default for FrameDecoder {
    fn default() -> Self {
        Self::with_limit(MAX_FRAME_BYTES)
    }
}

impl FrameDecoder {
    /// 指定单帧上限（单测用小上限验证超限路径）。
    pub fn with_limit(limit: usize) -> Self {
        Self {
            buffer: Vec::new(),
            scanned: 0,
            limit,
        }
    }

    /// 喂入一段字节，返回其中完整的消息（按到达顺序）。
    ///
    /// 消息体按 UTF-8 解码；Chromium 只发 UTF-8，个别非法字节用替换字符兜底，不丢整条。
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<String>, FrameTooLarge> {
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();
        let mut start = 0;
        let mut cursor = self.scanned;
        while let Some(offset) = self.buffer[cursor..]
            .iter()
            .position(|byte| *byte == FRAME_DELIMITER)
        {
            let end = cursor + offset;
            frames.push(String::from_utf8_lossy(&self.buffer[start..end]).into_owned());
            start = end + 1;
            cursor = start;
        }
        self.buffer.drain(..start);
        self.scanned = self.buffer.len();
        if self.buffer.len() > self.limit {
            return Err(FrameTooLarge {
                buffered: self.buffer.len(),
            });
        }
        Ok(frames)
    }

    /// 尚未凑成整条的字节数。
    pub fn pending_bytes(&self) -> usize {
        self.buffer.len()
    }
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod tests;
