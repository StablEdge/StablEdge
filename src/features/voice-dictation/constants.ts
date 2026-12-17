/**
 * 输入框听写的前端常量。宿主侧见 `src-tauri/src/commands/voice_input/`（断句与退出阈值在
 * `contracts.rs`），转写走公共 `asr_client`（经 DAB）。听写结果只填进输入框，发送仍由用户确认。
 */

/** 设置 › 通用 › 对话「语音听写」开关（UI 偏好，默认开）。 */
export const PREF_KEY_VOICE_DICTATION = "voice.dictation";
export const VOICE_DICTATION_PREF_ON = "1";
export const VOICE_DICTATION_PREF_OFF = "0";

/** 设置里的断句停顿（UI 偏好，毫秒）：说完停顿多久切出这一段送去转写，麦克风不关。 */
export const PREF_KEY_VOICE_PAUSE_MS = "voice.dictation.pauseMs";
/** 断句停顿的范围、默认值与档位，镜像宿主 `AUTO_STOP_SILENCE_MIN_MS / MAX_MS / DEFAULT_MS`。 */
export const VOICE_PAUSE_MIN_MS = 1_000;
export const VOICE_PAUSE_MAX_MS = 5_000;
export const VOICE_PAUSE_DEFAULT_MS = 3_000;
export const VOICE_PAUSE_STEP_MS = 1_000;

/** 能力声明在前端的缓存时长，与宿主 `asr_client::CAPABILITY_CACHE_TTL`（60 秒）一致。 */
export const VOICE_CAPABILITY_TTL_MS = 60_000;

/** 听写中在输入框打字时，最多隔这么久告诉宿主一次「有动静」（重置空闲结束计时）。 */
export const VOICE_ACTIVITY_THROTTLE_MS = 1_000;

/** 波形保留的电平帧数（宿主约 50ms 一帧）。 */
export const VOICE_LEVEL_HISTORY = 32;
