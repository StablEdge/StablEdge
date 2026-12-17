use super::super::pipe::{read_loop, write_loop, PipeTransport};
use super::*;
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// 等后台线程把消息送进通道的上限。
const RECV_GUARD: Duration = Duration::from_secs(5);

#[test]
fn encoded_frame_ends_with_a_single_delimiter() {
    let frame = encode_frame(r#"{"id":1}"#);
    assert_eq!(frame.last(), Some(&FRAME_DELIMITER));
    assert_eq!(frame.iter().filter(|b| **b == FRAME_DELIMITER).count(), 1);
}

#[test]
fn json_never_carries_a_raw_delimiter() {
    // 分帧依赖这一点：字符串里的 NUL 会被 serde_json 转义成 \u0000。
    let text = serde_json::json!({ "value": "a\u{0}b" }).to_string();
    assert!(!text.as_bytes().contains(&FRAME_DELIMITER));
    let mut decoder = FrameDecoder::default();
    assert_eq!(decoder.push(&encode_frame(&text)).unwrap(), vec![text]);
}

#[test]
fn decodes_one_whole_frame() {
    let mut decoder = FrameDecoder::default();
    assert_eq!(decoder.push(b"{\"id\":1}\0").unwrap(), vec!["{\"id\":1}"]);
    assert_eq!(decoder.pending_bytes(), 0);
}

#[test]
fn reassembles_a_frame_split_across_reads() {
    let mut decoder = FrameDecoder::default();
    assert!(decoder.push(b"{\"id\"").unwrap().is_empty());
    assert!(decoder.push(b":4").unwrap().is_empty());
    assert_eq!(decoder.pending_bytes(), 7);
    assert_eq!(decoder.push(b"2}\0").unwrap(), vec!["{\"id\":42}"]);
    assert_eq!(decoder.pending_bytes(), 0);
}

#[test]
fn splits_frames_that_arrive_glued_together() {
    let mut decoder = FrameDecoder::default();
    let frames = decoder.push(b"{\"a\":1}\0{\"b\":2}\0{\"c\"").unwrap();
    assert_eq!(frames, vec!["{\"a\":1}", "{\"b\":2}"]);
    assert_eq!(decoder.push(b":3}\0").unwrap(), vec!["{\"c\":3}"]);
}

#[test]
fn a_delimiter_alone_yields_an_empty_frame_and_keeps_order() {
    let mut decoder = FrameDecoder::default();
    assert_eq!(decoder.push(b"\0x\0").unwrap(), vec!["", "x"]);
}

#[test]
fn a_large_message_survives_many_small_chunks() {
    const LARGE_BYTES: usize = 3 * 1024 * 1024;
    const CHUNK_BYTES: usize = 4093;
    let body = format!(r#"{{"data":"{}"}}"#, "A".repeat(LARGE_BYTES));
    let frame = encode_frame(&body);
    let mut decoder = FrameDecoder::default();
    let mut out = Vec::new();
    for chunk in frame.chunks(CHUNK_BYTES) {
        out.extend(decoder.push(chunk).unwrap());
    }
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].len(), body.len());
    assert_eq!(out[0], body);
}

#[test]
fn an_unterminated_stream_past_the_limit_is_rejected() {
    const TEST_LIMIT: usize = 16;
    let mut decoder = FrameDecoder::with_limit(TEST_LIMIT);
    assert!(decoder.push(&[b'x'; TEST_LIMIT]).unwrap().is_empty());
    let error = decoder.push(b"y").unwrap_err();
    assert_eq!(error.buffered, TEST_LIMIT + 1);
}

#[test]
fn invalid_utf8_is_replaced_not_dropped() {
    let mut decoder = FrameDecoder::default();
    let frames = decoder.push(b"a\xffb\0").unwrap();
    assert_eq!(frames.len(), 1);
    assert!(frames[0].starts_with('a') && frames[0].ends_with('b'));
}

/// 按预设分块返回数据、最后报 EOF 的读端，模拟管道上的任意切分。
struct ChunkedReader(VecDeque<Vec<u8>>);

impl Read for ChunkedReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let Some(mut chunk) = self.0.pop_front() else {
            return Ok(0);
        };
        let n = chunk.len().min(buf.len());
        buf[..n].copy_from_slice(&chunk[..n]);
        if n < chunk.len() {
            self.0.push_front(chunk.split_off(n));
        }
        Ok(n)
    }
}

#[derive(Clone, Default)]
struct SharedWriter(Arc<Mutex<Vec<u8>>>);

impl Write for SharedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct BrokenWriter;

impl Write for BrokenWriter {
    fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
        Err(std::io::ErrorKind::BrokenPipe.into())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[test]
fn read_loop_delivers_frames_then_closes_on_eof() {
    let reader = ChunkedReader(VecDeque::from(vec![
        b"{\"id\":1}\0{\"id\"".to_vec(),
        b":2}\0".to_vec(),
        b"{\"partial\"".to_vec(),
    ]));
    let (tx, mut rx) = mpsc::unbounded_channel();
    read_loop(reader, tx);
    assert_eq!(rx.try_recv().unwrap(), "{\"id\":1}");
    assert_eq!(rx.try_recv().unwrap(), "{\"id\":2}");
    // 半截消息不会被当成完整消息交出去，EOF 后通道关闭。
    assert!(matches!(
        rx.try_recv(),
        Err(mpsc::error::TryRecvError::Disconnected)
    ));
}

#[test]
fn write_loop_appends_a_delimiter_to_each_message() {
    let sink = SharedWriter::default();
    let (tx, rx) = mpsc::unbounded_channel();
    tx.send("{\"id\":1}".to_string()).unwrap();
    tx.send("{\"id\":2}".to_string()).unwrap();
    drop(tx);
    write_loop(sink.clone(), rx);
    assert_eq!(&*sink.0.lock().unwrap(), b"{\"id\":1}\0{\"id\":2}\0");
}

#[test]
fn write_loop_stops_on_a_broken_pipe_and_releases_the_channel() {
    let (tx, rx) = mpsc::unbounded_channel();
    tx.send("{}".to_string()).unwrap();
    write_loop(BrokenWriter, rx);
    // 接收端已随写线程退出而 drop，后续发送立即失败，客户端据此报「连接已关闭」。
    assert!(tx.send("{}".to_string()).is_err());
}

#[tokio::test]
async fn pipe_transport_round_trips_through_its_threads() {
    let sink = SharedWriter::default();
    let reader = ChunkedReader(VecDeque::from(vec![b"{\"id\":7,\"result\":{}}\0".to_vec()]));
    let TransportChannels {
        outgoing,
        mut incoming,
    } = PipeTransport::new(reader, sink.clone()).open();
    let first = tokio::time::timeout(RECV_GUARD, incoming.recv())
        .await
        .unwrap();
    assert_eq!(first.as_deref(), Some("{\"id\":7,\"result\":{}}"));
    let closed = tokio::time::timeout(RECV_GUARD, incoming.recv())
        .await
        .unwrap();
    assert!(closed.is_none(), "EOF on the read side must close incoming");

    outgoing.send("{\"id\":8}".to_string()).unwrap();
    drop(outgoing);
    let deadline = tokio::time::Instant::now() + RECV_GUARD;
    while sink.0.lock().unwrap().is_empty() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(&*sink.0.lock().unwrap(), b"{\"id\":8}\0");
}
