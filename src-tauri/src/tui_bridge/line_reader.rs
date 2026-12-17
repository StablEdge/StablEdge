//! 按行读请求，读过的字节随手清零（K-ZERO）。
//!
//! 为什么不用 `BufReader::lines()`：把它返回的 `String` 包成 `Zeroizing` 只清得到那一行本身，
//! `BufReader` 自己的内部缓冲里还留着原文，`String` 变长时换下来的旧内存也不清。这里自己分行：
//!
//! - 能清到的：本模块的读缓冲（每段字节拷进行缓冲后立即清零）；行缓冲（`Zeroizing`，变长时
//!   另开一块、拷过去、旧的那块先清零再释放）；分派完以后 `params` 里的字符串
//!   （敏感方法，见 [`super::protocol_secret`]）。
//! - 清不到的：内核里的套接字接收缓冲；serde_json 解析带转义的字符串时用的临时缓冲；
//!   业务函数自己转存到服务层类型里的副本（各方法自己用 `Zeroizing` 收副本）。
//!
//! 超过上限的行直接当连接坏了（同原来的做法），不再整行读进内存再判断。

use tokio::io::{AsyncRead, AsyncReadExt};
use zeroize::{Zeroize, Zeroizing};

/// 每次从套接字读多少字节（同 tokio `BufReader` 的默认容量）。
const CHUNK_BYTES: usize = 8 * 1024;
const NEWLINE: u8 = b'\n';
const CARRIAGE_RETURN: u8 = b'\r';

/// 读到的一帧。
pub(super) enum Frame {
    /// 一整行，不含行尾的 `\n` / `\r\n`。
    Line(Zeroizing<Vec<u8>>),
    /// 这一行超过上限：调用方断开连接。
    TooLong,
    /// 对端关了或读出错。
    Closed,
}

pub(super) struct LineReader<R> {
    inner: R,
    chunk: Zeroizing<Vec<u8>>,
    /// `chunk[pos..filled]` 是读到了、还没交出去的字节；其余位置都是 0。
    pos: usize,
    filled: usize,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    pub(super) fn new(inner: R) -> Self {
        Self {
            inner,
            chunk: Zeroizing::new(vec![0; CHUNK_BYTES]),
            pos: 0,
            filled: 0,
        }
    }

    /// 读下一行；一行最多 `max_bytes` 字节（不含换行）。
    pub(super) async fn next(&mut self, max_bytes: usize) -> Frame {
        let mut line = Zeroizing::new(Vec::new());
        loop {
            if self.pos == self.filled {
                self.pos = 0;
                self.filled = 0;
                match self.inner.read(&mut self.chunk[..]).await {
                    Ok(0) | Err(_) if line.is_empty() => return Frame::Closed,
                    // 最后一行没有换行：照样交出去（同 `lines()`）。
                    Ok(0) | Err(_) => return Frame::Line(finish(line)),
                    Ok(read) => self.filled = read,
                }
            }
            let pending = &self.chunk[self.pos..self.filled];
            let (take, ended) = match pending.iter().position(|byte| *byte == NEWLINE) {
                Some(at) => (at, true),
                None => (pending.len(), false),
            };
            if line.len() + take > max_bytes {
                return Frame::TooLong;
            }
            push(&mut line, &pending[..take]);
            let consumed = take + usize::from(ended);
            self.chunk[self.pos..self.pos + consumed].zeroize();
            self.pos += consumed;
            if ended {
                return Frame::Line(finish(line));
            }
        }
    }
}

/// 去掉行尾的 `\r`（客户端按 `\r\n` 发时）。`pop` 只改长度；`Zeroizing<Vec>` 释放时连长度外的
/// 容量一起清零，所以那个字节不会漏。
fn finish(mut line: Zeroizing<Vec<u8>>) -> Zeroizing<Vec<u8>> {
    if line.last() == Some(&CARRIAGE_RETURN) {
        line.pop();
    }
    line
}

/// 往行缓冲后面接一段。放不下时另开一块会清零的缓冲（至少翻倍），旧的那块随 `Zeroizing` 释放清零，
/// 不让 `Vec` 自己扩容留下没清的旧内存。
fn push(line: &mut Zeroizing<Vec<u8>>, bytes: &[u8]) {
    let needed = line.len() + bytes.len();
    if needed > line.capacity() {
        let mut grown = Zeroizing::new(Vec::with_capacity(needed.max(line.capacity() * 2)));
        grown.extend_from_slice(line);
        *line = grown;
    }
    line.extend_from_slice(bytes);
}

#[cfg(test)]
#[path = "line_reader_tests.rs"]
mod tests;
