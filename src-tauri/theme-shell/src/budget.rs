//! 总读量预算。theme-peek 已经按条目限量，这里再兜一层：zip 炸弹、伪造的条目大小、
//! 反复回跳的中央目录，最多也只读这么多字节就报错。

use std::io::{self, Read, Seek, SeekFrom};

pub struct BudgetReader<R> {
    inner: R,
    remaining: u64,
}

impl<R> BudgetReader<R> {
    pub fn new(inner: R, budget: u64) -> Self {
        Self {
            inner,
            remaining: budget,
        }
    }
}

impl<R: Read> Read for BudgetReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            return Err(io::Error::other("theme shell read budget exhausted"));
        }
        let allowed = usize::try_from(self.remaining)
            .unwrap_or(usize::MAX)
            .min(buf.len());
        let window = buf
            .get_mut(..allowed)
            .ok_or_else(|| io::Error::other("theme shell read window"))?;
        let read = self.inner.read(window)?.min(allowed);
        self.remaining = self
            .remaining
            .saturating_sub(u64::try_from(read).unwrap_or(u64::MAX));
        Ok(read)
    }
}

/// 回跳不花预算：预算管的是实际读进来的字节。
impl<R: Seek> Seek for BudgetReader<R> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.inner.seek(pos)
    }
}
