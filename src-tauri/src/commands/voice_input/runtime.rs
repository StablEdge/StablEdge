//! 把听写会话放到独立线程上跑：录音、切段都在这一个线程里，每段的转写交给后台转写线程
//! （见 `engine::segment_queue`）；不再收音即关麦，线程退出时从 manager 上摘除会话。

use super::codes;
use super::engine::emit::{app_sink, SessionEmitter};
use super::segmenter::DictationPolicy;
use super::VoiceInputManager;
use crate::asr_client::AsrPhase;
use crate::commands::error::{CommandResult, SerializableError};
use std::sync::{mpsc, Arc};
use std::time::Instant;
use tauri::AppHandle;

const SESSION_THREAD_NAME: &str = "voice-input-session";

#[derive(Debug)]
pub enum VoiceControl {
    /// 结束听写：`emit_final` 为 true 时把正在说的这段也转出来再结束，为 false 时取消
    /// （没转完的段丢弃）。
    Stop { emit_final: bool },
    /// 用户在输入框里打字：算有动静，空闲结束的计时重来。
    Activity,
}

/// 听写转写：把一段 16 kHz 单声道 WAV 变成文本。在转写线程上同步调用，同一会话可能有
/// 几段同时在转（上限见 `MAX_INFLIGHT_SEGMENTS`）。
///
/// - `on_phase`：转写进入上传 / 排队 / 识别阶段时调用，会话据此通知界面。
/// - `cancelled`：实现方在等待服务端结果时周期性调用；返回 true 时尽快放弃并返回 `Ok(None)`。
///
/// 错误用 `CODE:说明` 串（见 [`codes::tagged`]）。录音字节只交给实现方上传，不得写日志或
/// 转给前端 / Sidecar。
pub trait Transcriber: Send + Sync {
    fn transcribe(
        &self,
        wav: Vec<u8>,
        on_phase: &dyn Fn(AsrPhase),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<String>, String>;
}

#[derive(Clone)]
pub struct SessionConfig {
    pub transcriber: Arc<dyn Transcriber>,
    /// 断句、空闲结束、会话上限等规则。
    pub policy: DictationPolicy,
}

pub fn start(
    app: AppHandle,
    manager: Arc<VoiceInputManager>,
    session_id: String,
    config: SessionConfig,
) -> CommandResult<()> {
    let (control_tx, control_rx) = mpsc::channel();
    manager.activate(&session_id, control_tx)?;

    let thread_session_id = session_id.clone();
    std::thread::Builder::new()
        .name(SESSION_THREAD_NAME.to_string())
        .spawn(move || {
            let sink = app_sink(app);
            if let Err(error) =
                super::engine::session::run(sink.clone(), &thread_session_id, control_rx, config)
            {
                SessionEmitter::new(sink, &thread_session_id, Instant::now()).error(error);
            }
            manager.clear(&thread_session_id);
        })
        .map_err(|error| {
            SerializableError::internal(codes::VOICE_INPUT_THREAD_START_FAILED, error)
        })?;
    Ok(())
}
