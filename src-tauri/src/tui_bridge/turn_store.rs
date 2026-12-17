//! 一轮的落库小件（从 `turn.rs` 拆出）：新对话标题、整轮重写、别的轮次里的方案卡标记。

use crate::commands::agent::headless_plan;
use crate::commands::agent::headless_transcript::TurnTranscript;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::commands::storage::plan_segments;
use crate::state::AppState;

use super::super::LOG_TARGET;

/// 新对话标题取第一句话的前多少个字符。
const TITLE_MAX_CHARS: usize = 30;

pub(super) fn title_of(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default()
        .chars()
        .take(TITLE_MAX_CHARS)
        .collect()
}

pub(super) async fn persist(
    threads: &ChannelThreads<'_>,
    thread_id: &str,
    turn_id: &str,
    t: &TurnTranscript,
) {
    if let Err(error) = threads.replace_turn(thread_id, turn_id, t.segments()).await {
        tracing::warn!(target: LOG_TARGET, code = %error.code, "tui turn persist failed");
    }
}

/// 别的轮次里的方案卡：被本轮新方案替代的置 `superseded`，被本轮执行完的置 `handed_off`。
pub(super) async fn mark_other_turns(
    state: &AppState,
    thread_id: &str,
    turn_id: &str,
    transcript: &TurnTranscript,
    succeeded: bool,
) {
    let marks = headless_plan::cross_turn_marks(transcript.segments(), succeeded);
    if let Err(error) = plan_segments::apply_plan_marks(state, thread_id, turn_id, &marks).await {
        tracing::warn!(target: LOG_TARGET, code = %error.code, "tui plan marks failed");
    }
}
