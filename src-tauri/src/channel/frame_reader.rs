//! 从 Connector 的 stdout 里按行取帧，且这一行的长度有上限。
//!
//! 分帧本身一行 `read_until` 就够了，但它没有上限：Connector 是这对进程里不可信的一半，一
//! 条不带换行的长流能把宿主的内存吃光。附件分块又确实需要**大**的行（一块 base64 就有几百
//! KiB），所以上限不能定得小，也不能没有——于是这里自己走 `fill_buf` / `consume`：超限的行
//! 边读边丢，只保留"这行废了"这个事实，然后从下一行继续。丢一行的代价是丢一块附件（装配台
//! 会因为 seq 断裂丢掉整份），而不是整条连接。
use tokio::io::{AsyncBufRead, AsyncBufReadExt};

/// 单行帧的字节上限。附件分块按 [`crate::channel::outbound_attachment::CHUNK_BYTES`] 切，
/// base64 后约 256 KiB，留一倍余量。
pub(super) const MAX_FRAME_LINE_BYTES: usize = 512 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FrameLine {
    /// 读到一行完整的帧（不含换行）。
    Line,
    /// 这一行超过上限，已被丢弃；缓冲区是空的。
    Oversized,
    /// 对端关闭了 stdout。
    Eof,
}

/// 读一行到 `buffer`（不含换行）。返回 [`FrameLine::Oversized`] 时 `buffer` 已被清空。
pub(super) async fn read_frame_line(
    reader: &mut (impl AsyncBufRead + Unpin),
    buffer: &mut Vec<u8>,
    cap: usize,
) -> std::io::Result<FrameLine> {
    buffer.clear();
    let mut overflowed = false;
    loop {
        // `available` 借着 reader，所以拷贝与位置计算都在这个块里做完，出块才 consume。
        let (newline_at, chunk_len) = {
            let available = reader.fill_buf().await?;
            if available.is_empty() {
                return Ok(match (overflowed, buffer.is_empty()) {
                    (true, _) => FrameLine::Oversized,
                    (false, true) => FrameLine::Eof,
                    (false, false) => FrameLine::Line,
                });
            }
            let newline_at = available.iter().position(|byte| *byte == b'\n');
            let take = newline_at.unwrap_or(available.len());
            if !overflowed {
                if buffer.len() + take > cap {
                    overflowed = true;
                    // 立刻还内存：超限行的意义只剩"跳过它"。
                    buffer.clear();
                    buffer.shrink_to_fit();
                } else {
                    buffer.extend_from_slice(&available[..take]);
                }
            }
            (newline_at, take)
        };
        match newline_at {
            Some(index) => {
                reader.consume(index + 1);
                return Ok(if overflowed {
                    FrameLine::Oversized
                } else {
                    FrameLine::Line
                });
            }
            None => reader.consume(chunk_len),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn read_all(input: &[u8], cap: usize) -> Vec<(FrameLine, String)> {
        let mut reader = tokio::io::BufReader::new(input);
        let mut buffer = Vec::new();
        let mut lines = Vec::new();
        loop {
            let outcome = read_frame_line(&mut reader, &mut buffer, cap)
                .await
                .expect("read");
            if outcome == FrameLine::Eof {
                return lines;
            }
            lines.push((outcome, String::from_utf8_lossy(&buffer).into_owned()));
        }
    }

    #[tokio::test]
    async fn lines_come_back_without_the_newline() {
        let lines = read_all(b"first\nsecond\n", 64).await;
        assert_eq!(
            lines,
            vec![
                (FrameLine::Line, "first".to_owned()),
                (FrameLine::Line, "second".to_owned()),
            ]
        );
    }

    #[tokio::test]
    async fn a_last_line_without_a_newline_still_counts() {
        let lines = read_all(b"only", 64).await;
        assert_eq!(lines, vec![(FrameLine::Line, "only".to_owned())]);
    }

    #[tokio::test]
    async fn an_oversized_line_is_dropped_and_reading_continues() {
        let mut input = b"a".repeat(200);
        input.push(b'\n');
        input.extend_from_slice(b"short\n");
        let lines = read_all(&input, 32).await;
        // 关键不变式：超限只赔掉那一行，后面的帧照读——否则一条坏行等于掉线。
        assert_eq!(
            lines,
            vec![
                (FrameLine::Oversized, String::new()),
                (FrameLine::Line, "short".to_owned()),
            ]
        );
    }

    #[tokio::test]
    async fn a_line_exactly_at_the_cap_is_still_a_line() {
        let mut input = b"a".repeat(32);
        input.push(b'\n');
        let lines = read_all(&input, 32).await;
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].0, FrameLine::Line);
        assert_eq!(lines[0].1.len(), 32);
    }
}
