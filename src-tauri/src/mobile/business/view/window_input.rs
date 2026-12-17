//! 窗口输入按对话合并（手机对话明细分批加载稿 §6，宿主投影输入瘦身）：窗口只送段落有变化的对话，
//! 没变的列在 [`BridgeInput::segments_unchanged`]、`segments` 留空，这里沿用上一份的段落；
//! 不在新输入里的对话照常移除，其余字段（在跑、状态行、队列……）一律以新的为准。
//!
//! 列为没变、上一份里却找不到的（宿主丢过输入，窗口还当送到了）：整份不收、沿用上一份，记下
//! `incomplete`，调用方据此回窗口 false，窗口清掉送出记录、下一份整份重送。

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::{BridgeInput, WindowProjection};

impl WindowProjection {
    /// 收下一份输入：没变的对话沿用上一份段落；缺上一份的整份不收，记 `incomplete`。
    pub(super) fn take_input(&mut self, mut next: BridgeInput) {
        let unchanged: HashSet<String> = std::mem::take(&mut next.segments_unchanged)
            .into_iter()
            .collect();
        if carry_segments(&mut self.input, &mut next, &unchanged) {
            self.input = next;
        } else {
            self.incomplete = true;
        }
    }

    /// 有输入因缺上一份段落没收下：返回 true 一次（调用方告诉窗口整份重送）。
    pub fn take_incomplete(&mut self) -> bool {
        std::mem::take(&mut self.incomplete)
    }
}

/// 把 `previous` 里 `unchanged` 那些对话的段落挪进 `next`。有一条在 `previous` 里找不到就
/// 两边都不动，返回 false。
fn carry_segments(
    previous: &mut BridgeInput,
    next: &mut BridgeInput,
    unchanged: &HashSet<String>,
) -> bool {
    if unchanged.is_empty() {
        return true;
    }
    let known: HashSet<&str> = previous
        .threads
        .iter()
        .map(|thread| thread.meta.id.as_str())
        .collect();
    let complete = next
        .threads
        .iter()
        .filter(|thread| unchanged.contains(&thread.meta.id))
        .all(|thread| known.contains(thread.meta.id.as_str()));
    if !complete {
        return false;
    }
    let mut kept: HashMap<String, Vec<Value>> = previous
        .threads
        .iter_mut()
        .filter(|thread| unchanged.contains(&thread.meta.id))
        .map(|thread| (thread.meta.id.clone(), std::mem::take(&mut thread.segments)))
        .collect();
    for thread in &mut next.threads {
        if !unchanged.contains(&thread.meta.id) {
            continue;
        }
        if let Some(segments) = kept.remove(&thread.meta.id) {
            thread.segments = segments;
        }
    }
    true
}

#[cfg(test)]
#[path = "window_input_tests.rs"]
mod tests;
