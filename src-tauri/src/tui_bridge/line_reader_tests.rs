use super::*;

fn text(frame: Frame) -> Option<String> {
    match frame {
        Frame::Line(line) => Some(String::from_utf8(line.to_vec()).unwrap()),
        Frame::TooLong | Frame::Closed => None,
    }
}

#[tokio::test]
async fn splits_lines_and_strips_line_endings() {
    let mut reader = LineReader::new(&b"one\r\ntwo\n\nlast"[..]);
    assert_eq!(text(reader.next(64).await).as_deref(), Some("one"));
    assert_eq!(text(reader.next(64).await).as_deref(), Some("two"));
    assert_eq!(text(reader.next(64).await).as_deref(), Some(""));
    assert_eq!(text(reader.next(64).await).as_deref(), Some("last"));
    assert!(matches!(reader.next(64).await, Frame::Closed));
}

#[tokio::test]
async fn lines_longer_than_a_chunk_are_joined() {
    let long = "x".repeat(CHUNK_BYTES * 3 + 7);
    let input = format!("{long}\nnext\n");
    let mut reader = LineReader::new(input.as_bytes());
    assert_eq!(text(reader.next(usize::MAX).await), Some(long));
    assert_eq!(text(reader.next(usize::MAX).await).as_deref(), Some("next"));
}

#[tokio::test]
async fn over_limit_line_is_too_long() {
    let mut reader = LineReader::new(&b"abcdef\n"[..]);
    assert!(matches!(reader.next(5).await, Frame::TooLong));
    let mut reader = LineReader::new(&b"abcde\n"[..]);
    assert_eq!(text(reader.next(5).await).as_deref(), Some("abcde"));
}

#[tokio::test]
async fn consumed_bytes_are_zeroed_in_the_read_buffer() {
    let mut reader = LineReader::new(&b"secret\nrest"[..]);
    assert_eq!(text(reader.next(64).await).as_deref(), Some("secret"));
    // 交出去的那一行（含换行）在读缓冲里已经清零，没交的还在。
    assert!(reader.chunk[..reader.pos].iter().all(|byte| *byte == 0));
    assert_eq!(&reader.chunk[reader.pos..reader.filled], b"rest");
}

#[test]
fn push_grows_into_a_fresh_buffer() {
    let mut line = Zeroizing::new(Vec::with_capacity(2));
    push(&mut line, b"ab");
    push(&mut line, b"cdef");
    assert_eq!(&line[..], b"abcdef");
    assert!(line.capacity() >= 6);
}
