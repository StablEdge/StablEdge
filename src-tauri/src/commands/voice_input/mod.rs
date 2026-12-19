//! 语音输入（0.4.5 只做输入框听写）：宿主连续录音、按停顿切段 → 转写服务（公共 `asr_client`，
//! 经 DAB）→ 结果按段依次填进输入框，由用户确认后发送。录音只留在宿主内存里，不落盘，不进
//! 日志、Sidecar 或前端 IPC。能力声明不可用时 `voice_input_start` 直接报错，不开麦。

pub(crate) mod capability;
pub mod codes;
mod contracts;
mod dab_transcriber;
mod engine;
/// macOS 麦克风授权（TCC）：开麦前查 / 请求、全零帧兜底（mac 分支专属，单测在所有平台跑）。
#[cfg(any(target_os = "macos", test))]
pub(crate) mod mic_permission;
mod pcm;
mod runtime;
#[cfg(test)]
mod runtime_tests;
mod segmenter;
#[cfg(test)]
mod segmenter_tests;
mod silence;

use crate::asr_client::AsrClient;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, State};

// `voice_asr_capability` 与其返回类型按完整路径 `capability::…` 注册和引用，不在这里转出。
pub use contracts::{
    VoiceInputEvent, VoiceInputEventKind, VoiceInputStartRequest, VoiceInputStartResponse,
    DICTATION_TRANSCRIBE_TIMEOUT,
};

/// 退出时等待会话线程释放麦克风的上限与轮询间隔。
const SHUTDOWN_AUDIO_WAIT: Duration = Duration::from_secs(2);
const SHUTDOWN_AUDIO_POLL: Duration = Duration::from_millis(10);

pub(crate) fn state_poisoned() -> SerializableError {
    SerializableError::new(codes::VOICE_INPUT_STATE_POISONED, "语音输入状态不可用")
}

#[derive(Debug)]
struct ActiveVoiceInput {
    session_id: String,
    control_tx: Option<mpsc::Sender<runtime::VoiceControl>>,
    cancel_requested: bool,
}

/// 听写会话的唯一协调者：同一时间只允许一个会话（一路麦克风）。
#[derive(Debug, Default)]
pub struct VoiceInputManager {
    active: Mutex<Option<ActiveVoiceInput>>,
    session_reserved: AtomicBool,
}

impl VoiceInputManager {
    /// 是否有听写会话在进行（含转写等待）。
    pub fn session_active(&self) -> bool {
        self.session_reserved.load(Ordering::SeqCst)
    }

    fn release(&self) {
        self.session_reserved.store(false, Ordering::SeqCst);
    }

    fn reserve(&self) -> CommandResult<String> {
        self.session_reserved
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| {
                SerializableError::new(codes::VOICE_INPUT_ALREADY_ACTIVE, "已有语音输入正在进行")
            })?;
        let mut active = self.active.lock().map_err(|_| {
            self.release();
            state_poisoned()
        })?;
        let session_id = uuid::Uuid::new_v4().to_string();
        *active = Some(ActiveVoiceInput {
            session_id: session_id.clone(),
            control_tx: None,
            cancel_requested: false,
        });
        Ok(session_id)
    }

    fn activate(
        &self,
        session_id: &str,
        control_tx: mpsc::Sender<runtime::VoiceControl>,
    ) -> CommandResult<()> {
        let mut active = self.active.lock().map_err(|_| state_poisoned())?;
        let Some(current) = active.as_mut() else {
            return Err(SerializableError::new(
                codes::VOICE_INPUT_SESSION_STALE,
                "语音输入会话已失效",
            ));
        };
        if current.session_id != session_id {
            return Err(SerializableError::new(
                codes::VOICE_INPUT_SESSION_STALE,
                "语音输入会话已被替换",
            ));
        }
        if current.cancel_requested {
            let _ = control_tx.send(runtime::VoiceControl::Stop { emit_final: false });
        }
        current.control_tx = Some(control_tx);
        Ok(())
    }

    /// 把控制指令送给会话线程。返回是否有会话收到；会话线程还没起来时只记住取消。
    fn control(&self, control: runtime::VoiceControl) -> CommandResult<bool> {
        let mut active = self.active.lock().map_err(|_| state_poisoned())?;
        let Some(current) = active.as_mut() else {
            return Ok(false);
        };
        if let Some(tx) = current.control_tx.as_ref() {
            tx.send(control).map_err(|_| {
                SerializableError::new(codes::VOICE_INPUT_SESSION_CLOSED, "语音输入已结束")
            })?;
        } else if matches!(control, runtime::VoiceControl::Stop { emit_final: false }) {
            current.cancel_requested = true;
        } else {
            return Ok(false);
        }
        Ok(true)
    }

    pub(crate) fn clear(&self, session_id: &str) {
        if let Ok(mut active) = self.active.lock() {
            if active
                .as_ref()
                .is_some_and(|item| item.session_id == session_id)
            {
                *active = None;
                self.release();
            }
        }
    }

    /// 取消进行中的听写并等会话线程放掉麦克风（有上限的短等待）。退出与重置时调用。
    pub fn shutdown_audio(&self) {
        let _ = self.control(runtime::VoiceControl::Stop { emit_final: false });
        let deadline = std::time::Instant::now() + SHUTDOWN_AUDIO_WAIT;
        while self.session_active() && std::time::Instant::now() < deadline {
            std::thread::sleep(SHUTDOWN_AUDIO_POLL);
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn voice_input_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request: Option<VoiceInputStartRequest>,
) -> CommandResult<VoiceInputStartResponse> {
    let request = request.unwrap_or_default();
    // 先占位再查能力声明，连点两次不会并发打两遍服务。
    let session_id = state.voice_input.reserve()?;
    let config = match dictation_config(&state, &request).await {
        Ok(config) => config,
        Err(error) => {
            state.voice_input.clear(&session_id);
            return Err(error);
        }
    };
    if let Err(error) = runtime::start(app, state.voice_input.clone(), session_id.clone(), config) {
        state.voice_input.clear(&session_id);
        return Err(error);
    }
    Ok(VoiceInputStartResponse { session_id })
}

/// 取租约、查能力声明、按声明选模型；单段上限取听写上限与模型时长上限的较小者。
async fn dictation_config(
    state: &AppState,
    request: &VoiceInputStartRequest,
) -> CommandResult<runtime::SessionConfig> {
    let client = AsrClient::from_state(state)
        .await
        .map_err(|error| error.to_command_error())?
        .with_usage_source(crate::asr_client::constants::USAGE_SOURCE_DICTATION);
    let declared = client
        .capability(false)
        .await
        .map_err(|error| error.to_command_error())?;
    let model = declared
        .require(capability::DICTATION_MODE)
        .map_err(|error| error.to_command_error())?;
    let segment_max = contracts::segment_max(model.constraints.max_duration_seconds);
    let model = Some(model.model.clone());
    Ok(runtime::SessionConfig {
        transcriber: Arc::new(dab_transcriber::DabTranscriber::new(client, model)),
        policy: request.policy(segment_max),
    })
}

/// 结束听写：正在说的这段也转出来，等所有段转完再结束。返回 false 表示当前没有可结束的听写。
#[tauri::command]
#[specta::specta]
pub async fn voice_input_stop(state: State<'_, AppState>) -> CommandResult<bool> {
    state
        .voice_input
        .control(runtime::VoiceControl::Stop { emit_final: true })
}

/// 取消听写（录音中或等待转写结果时都可以），没转完的段丢弃。返回 false 表示当前没有会话。
#[tauri::command]
#[specta::specta]
pub async fn voice_input_cancel(state: State<'_, AppState>) -> CommandResult<bool> {
    state
        .voice_input
        .control(runtime::VoiceControl::Stop { emit_final: false })
}

/// 用户在输入框里打字：算有动静，听写的空闲结束计时重来。前端节流后调用。
/// 返回 false 表示当前没有在听写。
#[tauri::command]
#[specta::specta]
pub async fn voice_input_activity(state: State<'_, AppState>) -> CommandResult<bool> {
    state.voice_input.control(runtime::VoiceControl::Activity)
}
