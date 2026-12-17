//! `--remote-debugging-pipe` 传输：宿主与 Edge 之间一对匿名管道，不经任何网络栈。
//!
//! 匿名管道不支持重叠 IO，所以收发各占一个阻塞线程：读线程 `ReadFile` 到 EOF（Edge 退出、
//! 崩溃或主动断开时内核关闭它那一端）；写线程从通道取消息、加 `\0` 写出，通道关闭（客户端
//! drop）或写失败即退出并关掉写端——Edge 读到 EOF 会自行关闭浏览器。

use super::transport::{encode_frame, CdpTransport, FrameDecoder, TransportChannels};
use std::io::{Read, Write};
use tokio::sync::mpsc;

/// 单次 `ReadFile` 的缓冲大小。
const READ_CHUNK_BYTES: usize = 64 * 1024;
const READER_THREAD_NAME: &str = "edge-cdp-pipe-read";
const WRITER_THREAD_NAME: &str = "edge-cdp-pipe-write";

/// 一对管道端点：`reader` 读 Edge 写出的消息，`writer` 写给 Edge。
///
/// 泛型只为单测能换成内存实现；生产里两端都是 [`std::fs::File`]（管道句柄）。
pub struct PipeTransport<R, W> {
    reader: R,
    writer: W,
}

impl<R, W> PipeTransport<R, W> {
    pub fn new(reader: R, writer: W) -> Self {
        Self { reader, writer }
    }
}

impl<R, W> CdpTransport for PipeTransport<R, W>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    fn open(self) -> TransportChannels {
        let (incoming_tx, incoming) = mpsc::unbounded_channel();
        let (outgoing, outgoing_rx) = mpsc::unbounded_channel();
        let reader = self.reader;
        let writer = self.writer;
        // 起线程失败时闭包连同通道端点一起被丢弃，客户端看到的就是「连接已断开」。
        spawn_named(READER_THREAD_NAME, move || read_loop(reader, incoming_tx));
        spawn_named(WRITER_THREAD_NAME, move || write_loop(writer, outgoing_rx));
        TransportChannels { outgoing, incoming }
    }
}

fn spawn_named(name: &str, body: impl FnOnce() + Send + 'static) {
    if let Err(error) = std::thread::Builder::new()
        .name(name.to_string())
        .spawn(body)
    {
        tracing::error!(
            target: "stabledge::agent_browser",
            thread = name,
            %error,
            "spawn CDP pipe thread failed"
        );
    }
}

/// 读到 EOF、出错、超限或接收方消失为止；返回时 `incoming` 发送端被 drop，客户端随即感知断开。
pub(super) fn read_loop<R: Read>(mut reader: R, incoming: mpsc::UnboundedSender<String>) {
    let mut decoder = FrameDecoder::default();
    let mut chunk = vec![0u8; READ_CHUNK_BYTES];
    loop {
        let read = match reader.read(&mut chunk) {
            // Windows 上对端关闭管道时 `ReadFile` 报 ERROR_BROKEN_PIPE，std 已把它映射成 Ok(0)。
            Ok(0) => break,
            Ok(n) => n,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                tracing::debug!(
                    target: "stabledge::agent_browser",
                    %error,
                    "CDP pipe read failed; treating as disconnect"
                );
                break;
            }
        };
        match decoder.push(&chunk[..read]) {
            Ok(frames) => {
                for frame in frames {
                    if incoming.send(frame).is_err() {
                        return;
                    }
                }
            }
            Err(error) => {
                tracing::warn!(target: "stabledge::agent_browser", %error, "dropping CDP pipe");
                break;
            }
        }
    }
    if decoder.pending_bytes() > 0 {
        tracing::debug!(
            target: "stabledge::agent_browser",
            bytes = decoder.pending_bytes(),
            "CDP pipe closed with a partial frame"
        );
    }
}

/// 逐条写出直到通道关闭或写失败；返回时 `writer` 被 drop，管道写端关闭。
pub(super) fn write_loop<W: Write>(mut writer: W, mut outgoing: mpsc::UnboundedReceiver<String>) {
    while let Some(message) = outgoing.blocking_recv() {
        let frame = encode_frame(&message);
        if let Err(error) = writer.write_all(&frame).and_then(|()| writer.flush()) {
            tracing::debug!(
                target: "stabledge::agent_browser",
                %error,
                "CDP pipe write failed; closing"
            );
            break;
        }
    }
}
