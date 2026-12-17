//! 发一轮前的公共准备（[`prepare_turn`]），从 `turn.rs` 拆出（行数护栏）；由 `turn.rs` 经 `#[path]`
//! 挂成子模块并原样再导出，调用方照旧写 `turn::prepare_turn` / `turn::PreparedTurn`。

use super::store::title_of;
use crate::commands::agent::request::SendMessageRequest;
use crate::commands::storage::channel_inbound_meta::append_inbound_with_metadata;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::tui_bridge::protocol::BridgeError;
use crate::tui_bridge::threads::{ensure_logged_in, turn_model};
use crate::tui_bridge::turn_changes::{baseline, Baseline};
use crate::tui_bridge::turn_sink::SystemInbound;
use crate::tui_bridge::turn_slot::{self, TurnSlot};

/// 带给模型的历史：最近多少条、每条最多多少字符（sidecar 自己还会再压缩）。
const HISTORY_MAX_ITEMS: usize = 200;
const HISTORY_MAX_ITEM_CHARS: usize = 32 * 1024;

/// 发一轮前的公共准备（`turn.send` 与专注 runner 共用）：确认已登录、占位（这条对话正在别处跑就回
/// `TURN_BUSY`，见 [`turn_slot`]）、对话存在，定模型与思考强度，取历史、写入用户消息，记下轮前改动基线，
/// 构造请求。模式字段由调用方填。占位交给 [`super::run_turn`]，一轮跑完才放。
pub(in crate::tui_bridge) struct PreparedTurn {
    pub request: SendMessageRequest,
    pub before: Baseline,
    pub model: String,
    pub effort: Option<String>,
    pub slot: TurnSlot,
    /// 带 `metadata` 写入的用户段 id（只有 [`SystemInbound`] 轮有）。
    pub user_segment_id: Option<String>,
}

pub(in crate::tui_bridge) async fn prepare_turn(
    thread_id: &str,
    text: &str,
    inbound: Option<&str>,
    requested_model: Option<&str>,
    requested_effort: Option<&str>,
    system: Option<SystemInbound>,
) -> Result<PreparedTurn, BridgeError> {
    let thread_id = thread_id.to_owned();
    let state = crate::host::app_state();
    ensure_logged_in(state).await?;
    // 先占位再写库：被拒的一轮不建对话、不写用户消息。
    let slot = turn_slot::acquire(&thread_id).await?;
    let threads = ChannelThreads::from(state);
    let title = system.as_ref().map_or(text, |s| s.display.as_str());
    threads
        .ensure_thread(&thread_id, &title_of(title), None)
        .await?;
    let model = turn_model(state, &thread_id, requested_model).await?;
    let effort =
        crate::tui_bridge::models::turn_effort(state, &thread_id, &model, requested_effort).await?;
    // 历史先取、用户消息后写：这一句是本轮的 content，不能在 history 里再出现一次。
    let history = threads
        .thread_history(&thread_id, HISTORY_MAX_ITEMS, HISTORY_MAX_ITEM_CHARS)
        .await?;
    let user_segment_id = match &system {
        Some(system) => Some(
            append_inbound_with_metadata(state, &thread_id, &system.display, &system.metadata)
                .await?,
        ),
        None => {
            // 空串表示这一轮不写用户消息（模型失败续跑）。
            let shown = inbound.unwrap_or(text);
            if !shown.is_empty() {
                threads.append_inbound(&thread_id, shown).await?;
            }
            None
        }
    };
    let stream_id = uuid::Uuid::new_v4().to_string();
    let before = baseline(&state.user_root(), &thread_id);
    let request = SendMessageRequest {
        message: text.to_owned(),
        thread_id: thread_id.clone(),
        stream_id: stream_id.clone(),
        assistant_turn_id: Some(stream_id.clone()),
        history: Some(history.items),
        // 压缩过的对话前缀已换，缓存阶段要跟着走（同图形版请求里的 cacheEpoch）。
        cache_epoch: Some(history.cache_epoch),
        model_key: Some(model.clone()),
        enable_thinking: Some(true),
        reasoning_effort: effort.clone(),
        ..SendMessageRequest::default()
    };
    Ok(PreparedTurn {
        request,
        before,
        model,
        effort,
        slot,
        user_segment_id,
    })
}
