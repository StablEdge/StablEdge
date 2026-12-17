//! 单个条目的写出预算（从 `mod.rs` 拆出，保持入口文件在 300 行内）。

use super::limits::RATIO_EXEMPT_BYTES;
use super::ArchiveExtractError;
use std::io::{Read, Write};

/// 单个条目允许写出的字节预算：单文件上限、压缩比折算上限、总量剩余额度三者取小。
pub(super) struct EntryBudget {
    declared: u64,
    max_single: u64,
    ratio_cap: Option<u64>,
    remaining_total: u64,
}

impl EntryBudget {
    pub(super) fn new(
        entry: &zip::read::ZipFile<'_>,
        archive_len: u64,
        max_single: u64,
        max_ratio: Option<u64>,
        remaining_total: u64,
    ) -> Self {
        // 压缩字节数取自 zip 头，可能被虚报得很大来放宽比值；它不可能超过整包字节数。
        let compressed = entry.compressed_size().min(archive_len);
        let ratio_cap =
            max_ratio.map(|ratio| compressed.saturating_mul(ratio).max(RATIO_EXEMPT_BYTES));
        Self {
            declared: entry.size(),
            max_single,
            ratio_cap,
            remaining_total,
        }
    }

    fn limit(&self) -> u64 {
        self.max_single
            .min(self.remaining_total)
            .min(self.ratio_cap.unwrap_or(u64::MAX))
    }

    pub(super) fn copy<R: Read, W: Write>(
        &self,
        entry: &mut R,
        out: &mut W,
    ) -> Result<u64, ArchiveExtractError> {
        if self.declared > self.max_single {
            return Err(ArchiveExtractError::FileTooLarge);
        }
        let mut limited = entry.by_ref().take(self.limit().saturating_add(1));
        let written = std::io::copy(&mut limited, out)?;
        self.check(written)?;
        Ok(written)
    }

    /// 读到的字节超过预算时，按「单文件 → 压缩比 → 总量」的顺序归因。
    fn check(&self, written: u64) -> Result<(), ArchiveExtractError> {
        if written > self.max_single {
            return Err(ArchiveExtractError::FileTooLarge);
        }
        if self.ratio_cap.is_some_and(|cap| written > cap) {
            return Err(ArchiveExtractError::CompressionRatioTooHigh);
        }
        if written > self.remaining_total {
            return Err(ArchiveExtractError::ExpandedTooLarge);
        }
        Ok(())
    }
}
