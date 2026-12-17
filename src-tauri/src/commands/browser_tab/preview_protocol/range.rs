//! `Range` 请求头解析与响应窗口规划（音视频拖动、大文件分段读）。
//!
//! 只支持单段 `bytes=a-b` / `bytes=a-` / `bytes=-n`；多段或语法错误按 RFC 9110
//! 忽略 Range、当作整文件请求。整文件超过上限返回 413，单段超过上限截短。

use super::constants::{MAX_FULL_RESPONSE_BYTES, MAX_RANGE_CHUNK_BYTES, RANGE_UNIT_PREFIX};

/// 响应大小上限；测试里可注入更小的值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PreviewLimits {
    pub max_full_bytes: u64,
    pub max_range_chunk_bytes: u64,
}

impl Default for PreviewLimits {
    fn default() -> Self {
        Self {
            max_full_bytes: MAX_FULL_RESPONSE_BYTES,
            max_range_chunk_bytes: MAX_RANGE_CHUNK_BYTES,
        }
    }
}

/// 读多少、回什么状态。`Partial` 的 `end` 为闭区间末字节。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RangePlan {
    Full,
    Partial { start: u64, end: u64 },
    Unsatisfiable,
    TooLarge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParsedRange {
    From(u64, Option<u64>),
    Suffix(u64),
}

fn parse_single_range(header: &str) -> Option<ParsedRange> {
    let spec = header.trim().strip_prefix(RANGE_UNIT_PREFIX)?.trim();
    if spec.contains(',') {
        return None;
    }
    let (first, last) = spec.split_once('-')?;
    let (first, last) = (first.trim(), last.trim());
    if first.is_empty() {
        return last.parse().ok().map(ParsedRange::Suffix);
    }
    let start: u64 = first.parse().ok()?;
    if last.is_empty() {
        return Some(ParsedRange::From(start, None));
    }
    let end: u64 = last.parse().ok()?;
    (end >= start).then_some(ParsedRange::From(start, Some(end)))
}

/// 按请求头与文件长度规划响应。
pub(crate) fn plan_range(header: Option<&str>, len: u64, limits: &PreviewLimits) -> RangePlan {
    let parsed = header.and_then(parse_single_range);
    let Some(parsed) = parsed else {
        return if len > limits.max_full_bytes {
            RangePlan::TooLarge
        } else {
            RangePlan::Full
        };
    };
    let (start, end) = match parsed {
        ParsedRange::Suffix(0) => return RangePlan::Unsatisfiable,
        ParsedRange::Suffix(n) => (len.saturating_sub(n), len.saturating_sub(1)),
        ParsedRange::From(start, end) => {
            (start, end.unwrap_or(u64::MAX).min(len.saturating_sub(1)))
        }
    };
    if len == 0 || start >= len {
        return RangePlan::Unsatisfiable;
    }
    let chunk = limits.max_range_chunk_bytes.max(1);
    let end = end.min(start.saturating_add(chunk - 1));
    RangePlan::Partial { start, end }
}

/// `Content-Range` 取值。
pub(crate) fn content_range(start: u64, end: u64, len: u64) -> String {
    format!("bytes {start}-{end}/{len}")
}

/// 416 响应的 `Content-Range` 取值。
pub(crate) fn unsatisfied_range(len: u64) -> String {
    format!("bytes */{len}")
}
