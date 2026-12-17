//! 心跳判定结果的输出：写 host.log、记 `renderer_stall` 退出原因事件。判定与计时在主文件。

use super::first_beat::FirstBeatMissing;
use super::{BeatOutcome, StallReport, LOG_TARGET};
use crate::crash::{record_event, ExitReason};

/// 一次心跳之后按判定结果写日志。
pub(super) fn log_beat(label: &str, summary: &str, outcome: BeatOutcome) {
    match outcome {
        BeatOutcome::Quiet => {}
        BeatOutcome::Log => {
            tracing::info!(target: LOG_TARGET, window = %label, "renderer heartbeat {summary}");
        }
        BeatOutcome::Notable { previous } => {
            let previous = previous.unwrap_or_else(|| "-".to_string());
            tracing::warn!(
                target: LOG_TARGET,
                window = %label,
                "renderer heartbeat busy {summary}; previous {previous}"
            );
        }
        BeatOutcome::Recovered(silent_for) => {
            tracing::warn!(
                target: LOG_TARGET,
                window = %label,
                silent_secs = silent_for.as_secs(),
                "renderer heartbeat recovered {summary}"
            );
        }
    }
}

/// 心跳中断：error 日志带最近几次心跳，并记一条事件。
pub(super) fn stall(report: &StallReport) {
    let detail = report.detail();
    let recent = report.recent.join(" | ");
    tracing::error!(
        target: LOG_TARGET,
        %detail,
        "renderer stall: heartbeat missing; recent {recent}"
    );
    record_event(ExitReason::RendererStall, Some(&detail));
}

/// 页面开始加载后一次心跳都没来：同样按卡死记事件。
pub(super) fn first_beat_missing(missing: &FirstBeatMissing) {
    let detail = missing.detail();
    tracing::error!(
        target: LOG_TARGET,
        %detail,
        "renderer stall: first heartbeat missing"
    );
    record_event(ExitReason::RendererStall, Some(&detail));
}
