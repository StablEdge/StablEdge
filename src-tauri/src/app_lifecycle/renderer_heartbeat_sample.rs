//! 前端心跳的数据形状（`diagnostics_renderer_heartbeat` 入参）与一行日志摘要。

use serde::Deserialize;
use specta::Type;

use crate::security::redaction::redact_and_truncate;

/// 长任务总时长超过它（毫秒，一个心跳周期内）就每次都写日志。
pub(crate) const NOTABLE_LONG_TASK_MS: u32 = 5_000;
/// JS 堆超过它（MB）就每次都写日志。
pub(crate) const NOTABLE_HEAP_MB: u32 = 1_024;
/// 每次心跳最多保留几路流。
pub(crate) const MAX_STREAMS: usize = 8;
/// 对话 id 截断长度。
pub(crate) const MAX_THREAD_ID_CHARS: usize = 64;
/// 最长一帧来源描述的截断长度。
pub(crate) const MAX_TOP_CHARS: usize = 200;

/// 一路流在上一个心跳周期内收到的事件数。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
pub struct RendererStreamRate {
    pub thread_id: String,
    pub events: u32,
}

/// 前端心跳的内容。数值都是前端自报，宿主只截断、写日志，不据此做别的决定。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
pub struct RendererHeartbeat {
    /// JS 堆已用（MB）；运行时不提供时为 `null`。
    pub heap_used_mb: Option<u32>,
    /// JS 堆上限（MB）。
    pub heap_limit_mb: Option<u32>,
    /// 页面 DOM 节点数。
    pub dom_nodes: u32,
    /// 上一个心跳周期内长任务（>50ms）总时长（毫秒）。
    pub long_task_ms: u32,
    /// 上一个心跳周期内最长的一个长任务（毫秒）。
    pub long_task_max_ms: u32,
    /// 距上一次心跳的实际间隔（毫秒，前端时钟）；第一次为 0。
    pub interval_ms: u32,
    /// 上一个心跳周期里最长一帧是谁占的（Long Animation Frames：帧长、脚本合计、开销最大的脚本入口与位置）；
    /// 运行时不支持或本周期没有长帧时为 `null`。脚本合计远小于帧长时，多半是 GC 或样式 / 布局。
    pub long_task_top: Option<String>,
    /// 页面当前是否可见。
    pub visible: bool,
    /// 每路流的事件数，按事件数从多到少。
    pub streams: Vec<RendererStreamRate>,
}

impl RendererHeartbeat {
    /// 限制流条数与对话 id 长度（入参不可信）。
    pub(crate) fn sanitized(mut self) -> Self {
        self.long_task_top = self
            .long_task_top
            .take()
            .map(|top| redact_and_truncate(top, MAX_TOP_CHARS));
        self.streams.truncate(MAX_STREAMS);
        for stream in &mut self.streams {
            if stream.thread_id.chars().count() > MAX_THREAD_ID_CHARS {
                stream.thread_id = stream.thread_id.chars().take(MAX_THREAD_ID_CHARS).collect();
            }
        }
        self
    }

    /// 这次心跳是否值得单独写一行日志。
    pub(crate) fn notable(&self) -> bool {
        self.long_task_ms >= NOTABLE_LONG_TASK_MS
            || self.heap_used_mb.is_some_and(|mb| mb >= NOTABLE_HEAP_MB)
    }

    /// 一行摘要：`heap=812/4096MB dom=2400 lt=18200ms(max 920) in 30s visible streams=a:42,b:12`。
    pub(crate) fn summary(&self) -> String {
        let heap = match (self.heap_used_mb, self.heap_limit_mb) {
            (Some(used), Some(limit)) => format!("{used}/{limit}MB"),
            (Some(used), None) => format!("{used}MB"),
            _ => "?".to_string(),
        };
        let streams = if self.streams.is_empty() {
            "-".to_string()
        } else {
            self.streams
                .iter()
                .map(|s| format!("{}:{}", s.thread_id, s.events))
                .collect::<Vec<_>>()
                .join(",")
        };
        let top = match &self.long_task_top {
            Some(top) => format!(" top=[{top}]"),
            None => String::new(),
        };
        format!(
            "heap={heap} dom={} lt={}ms(max {}) in {}s {} streams={streams}{top}",
            self.dom_nodes,
            self.long_task_ms,
            self.long_task_max_ms,
            self.interval_ms / 1000,
            if self.visible { "visible" } else { "hidden" },
        )
    }
}
