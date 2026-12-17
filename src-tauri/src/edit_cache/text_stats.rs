//! 改动汇总用的文本判定与行级增删统计（11-23 从 changes.rs 拆出，逻辑原样）。

use std::collections::HashMap;

use super::constants::BINARY_SNIFF_BYTES;

/// 开头一段含 NUL 或整体不是 UTF-8 时视为二进制，返回 `None`。
pub(super) fn as_text(bytes: &[u8]) -> Option<&str> {
    let head = &bytes[..bytes.len().min(BINARY_SNIFF_BYTES)];
    if head.contains(&0) {
        return None;
    }
    std::str::from_utf8(bytes).ok()
}

/// 行级增删统计：去掉公共首尾后按行多重集合比较，重排的行不计入，足够卡片展示。
pub(super) fn line_stats(old: &str, new: &str) -> (u32, u32) {
    let old: Vec<&str> = old.lines().collect();
    let new: Vec<&str> = new.lines().collect();
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let old_mid = &old[prefix..old.len() - suffix];
    let new_mid = &new[prefix..new.len() - suffix];
    let mut pool: HashMap<&str, u32> = HashMap::new();
    for line in old_mid {
        *pool.entry(line).or_default() += 1;
    }
    let mut added = 0u32;
    for line in new_mid {
        match pool.get_mut(line) {
            Some(n) if *n > 0 => *n -= 1,
            _ => added += 1,
        }
    }
    (added, pool.values().sum())
}
