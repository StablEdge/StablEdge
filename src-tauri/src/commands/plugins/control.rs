//! 对话里的「继续」卡片（Q312 乙）：查询卡片状态、点击继续。
//!
//! 卡片 id 由宿主在 Agent 网关拦截 pc.* 暂停结果时生成（`plugin_worker/control/cards.rs`），
//! 插件的 resume_token 只留在宿主内存表里，前端只见 card_id。业务逻辑在
//! `plugin_worker/control/resume.rs`，本文件只做命令入参、对话忙判断与错误映射。

use serde::Serialize;
#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin_worker::codes::{
    PLUGIN_CONTROL_CARD_THREAD_MISMATCH, PLUGIN_CONTROL_RESUME_EXPIRED, PLUGIN_CONTROL_THREAD_BUSY,
};
use crate::plugin_worker::control::resume::{broker_invoker, card_status, resume_card};
use crate::state::AppState;

/// 续跑系统消息的来源标记，与 `SystemOrigin::PluginResume` 的序列化值一致。
pub const PLUGIN_RESUME_SYSTEM_ORIGIN: &str = "plugin_resume";

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginControlStatus {
    pub card_id: String,
    /// `"active"` | `"expired"`。
    pub state: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginControlResume {
    /// 宿主常量拼接的系统消息正文，前端原样作为 system turn 发出。
    pub content: String,
    /// 固定为 `"plugin_resume"`。
    pub system_origin: String,
}

fn control_error(code: &'static str) -> SerializableError {
    match code {
        PLUGIN_CONTROL_THREAD_BUSY => {
            SerializableError::retryable(code, "对话正在进行中，请等这一轮结束后再继续")
        }
        PLUGIN_CONTROL_CARD_THREAD_MISMATCH => {
            SerializableError::new(code, "这张卡片不属于当前对话")
        }
        _ => SerializableError::new(PLUGIN_CONTROL_RESUME_EXPIRED, "这一步已失效，无法继续"),
    }
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_control_status(
    state: State<'_, AppState>,
    card_id: String,
) -> CommandResult<PluginControlStatus> {
    let broker = &state.worker_broker;
    let invoker = broker_invoker(broker);
    let card_state = card_status(&broker.control().cards, &invoker, &card_id).await;
    Ok(PluginControlStatus {
        card_id,
        state: card_state.as_str().to_owned(),
    })
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_control_resume(
    state: State<'_, AppState>,
    thread_id: String,
    card_id: String,
) -> CommandResult<PluginControlResume> {
    let thread_busy = state
        .stream_abort
        .read()
        .await
        .active_streams()
        .iter()
        .any(|stream| stream.thread_id == thread_id);
    let broker = &state.worker_broker;
    let invoker = broker_invoker(broker);
    let content = resume_card(
        &broker.control().cards,
        &invoker,
        &thread_id,
        &card_id,
        thread_busy,
    )
    .await
    .map_err(control_error)?;
    Ok(PluginControlResume {
        content,
        system_origin: PLUGIN_RESUME_SYSTEM_ORIGIN.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_errors_keep_codes_and_only_busy_is_retryable() {
        let busy = control_error(PLUGIN_CONTROL_THREAD_BUSY);
        assert_eq!(busy.code, PLUGIN_CONTROL_THREAD_BUSY);
        assert!(busy.retryable);
        let mismatch = control_error(PLUGIN_CONTROL_CARD_THREAD_MISMATCH);
        assert_eq!(mismatch.code, PLUGIN_CONTROL_CARD_THREAD_MISMATCH);
        assert!(!mismatch.retryable);
        let expired = control_error(PLUGIN_CONTROL_RESUME_EXPIRED);
        assert_eq!(expired.code, PLUGIN_CONTROL_RESUME_EXPIRED);
        assert!(!expired.retryable);
    }
}
