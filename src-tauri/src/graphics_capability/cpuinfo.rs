//! `/proc/cpuinfo` 文本解析（纯函数）。多核机器每个核一段，判定只要第一个出现的值。

use super::constants::{
    CPUINFO_FLAGS_KEY, CPUINFO_IMPLEMENTER_KEY, CPUINFO_MODEL_KEYS, CPUINFO_PART_KEY,
    CPUINFO_SEPARATOR, HEX_PREFIX, HEX_RADIX, HYPERVISOR_FLAG,
};
use super::facts::CpuFacts;

pub fn parse(text: &str) -> CpuFacts {
    let mut facts = CpuFacts::default();
    let mut model_rank: Option<usize> = None;
    let mut flags_seen = false;
    for line in text.lines() {
        let Some((raw_key, raw_value)) = line.split_once(CPUINFO_SEPARATOR) else {
            continue;
        };
        let key = raw_key.trim().to_ascii_lowercase();
        let value = raw_value.trim();
        if let Some(rank) = CPUINFO_MODEL_KEYS.iter().position(|k| *k == key) {
            // 同一份 cpuinfo 可能同时有 `model name` 与 `Hardware`，按名单顺序取更靠前的。
            let better = match model_rank {
                Some(current) => rank < current,
                None => true,
            };
            if better && !value.is_empty() {
                facts.model = Some(value.to_owned());
                model_rank = Some(rank);
            }
        } else if key == CPUINFO_IMPLEMENTER_KEY {
            facts.implementer = facts.implementer.or_else(|| parse_hex(value));
        } else if key == CPUINFO_PART_KEY {
            facts.part = facts.part.or_else(|| parse_hex(value));
        } else if key == CPUINFO_FLAGS_KEY && !flags_seen {
            flags_seen = true;
            facts.hypervisor = value.split_whitespace().any(|flag| flag == HYPERVISOR_FLAG);
        }
    }
    facts
}

fn parse_hex(value: &str) -> Option<u32> {
    let lower = value.to_ascii_lowercase();
    let digits = lower.strip_prefix(HEX_PREFIX).unwrap_or(&lower);
    u32::from_str_radix(digits, HEX_RADIX).ok()
}

#[cfg(test)]
#[path = "cpuinfo_tests.rs"]
mod cpuinfo_tests;
