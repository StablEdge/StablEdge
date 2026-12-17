//! 请求行的拼法（K-ZERO）：先量出序列化后的长度、一次开够容量，再序列化进 `Zeroizing` 缓冲，
//! 写完释放时连同容量一起清零。直接 `to_vec` 的话 `Vec` 边写边扩容，换下来的旧内存不会清。

use std::io;

use serde_json::Value;
use zeroize::Zeroizing;

const NEWLINE: u8 = b'\n';

/// 只数字节、不存内容的写入端：量长度用。
struct Counter(usize);

impl io::Write for Counter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// 一行完整的请求（带行尾换行），缓冲释放时清零。
pub(super) fn encode_line(value: &Value) -> io::Result<Zeroizing<Vec<u8>>> {
    let mut counter = Counter(0);
    serde_json::to_writer(&mut counter, value)?;
    let mut line = Zeroizing::new(Vec::with_capacity(counter.0 + 1));
    serde_json::to_writer(&mut *line, value)?;
    line.push(NEWLINE);
    Ok(line)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn line_is_json_plus_newline_without_regrowing() {
        let value = json!({"id": 1, "method": "mcp.secret.set", "params": {"value": "s"}});
        let line = encode_line(&value).unwrap();
        assert_eq!(line.last(), Some(&NEWLINE));
        let parsed: Value = serde_json::from_slice(&line[..line.len() - 1]).unwrap();
        assert_eq!(parsed, value);
        // 容量一次开够：没有扩容换下来的旧缓冲。
        assert_eq!(line.capacity(), line.len());
    }
}
