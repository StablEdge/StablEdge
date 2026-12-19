/**
 * 语音输入域（输入框听写 + 公共转写客户端）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * `VOICE_INPUT_*` 与 `src-tauri/src/commands/voice_input/codes.rs` 对齐，`VOICE_ASR_*` 与
 * `src-tauri/src/asr_client/codes.rs` 对齐；调用方一律经 `ERROR_CODE.VOICE_*` 引用。
 * 登记见 `docs/error-codes.md`「语音输入」一节（§46.2 是转写服务）。
 */
export const VOICE_ERROR = {
  // ---- 听写会话 ----
  /** 已有听写会话占用麦克风。 */
  VOICE_INPUT_ALREADY_ACTIVE: "VOICE_INPUT_ALREADY_ACTIVE",
  /** 会话状态锁中毒（宿主内部错误）。 */
  VOICE_INPUT_STATE_POISONED: "VOICE_INPUT_STATE_POISONED",
  /** 会话已结束或已被新的会话替换。 */
  VOICE_INPUT_SESSION_STALE: "VOICE_INPUT_SESSION_STALE",
  /** 会话线程已退出，控制指令送不到。 */
  VOICE_INPUT_SESSION_CLOSED: "VOICE_INPUT_SESSION_CLOSED",
  /** 会话线程起不来。 */
  VOICE_INPUT_THREAD_START_FAILED: "VOICE_INPUT_THREAD_START_FAILED",
  /** 引擎报出的错误没有带错误码时的兜底码。 */
  VOICE_INPUT_FAILED: "VOICE_INPUT_FAILED",
  /** 整个听写会话都没有检测到说话声（没有提交任何识别）。 */
  VOICE_INPUT_NO_SPEECH: "VOICE_INPUT_NO_SPEECH",
  /** 开麦后一直收不到麦克风的音频帧（设备被占用、驱动没出声等），与「没人说话」不同。 */
  VOICE_INPUT_NO_AUDIO: "VOICE_INPUT_NO_AUDIO",

  // ---- 麦克风 ----
  /** 系统没有默认麦克风。 */
  VOICE_INPUT_DEVICE_MISSING: "VOICE_INPUT_DEVICE_MISSING",
  /** 读取麦克风默认格式失败。 */
  VOICE_INPUT_DEVICE_CONFIG_FAILED: "VOICE_INPUT_DEVICE_CONFIG_FAILED",
  /** 打开或启动麦克风流失败（含系统隐私设置禁止应用使用麦克风）。 */
  VOICE_INPUT_DEVICE_START_FAILED: "VOICE_INPUT_DEVICE_START_FAILED",
  /** 采集过程中设备流报错（拔出、被独占等）。 */
  VOICE_INPUT_DEVICE_STREAM_FAILED: "VOICE_INPUT_DEVICE_STREAM_FAILED",
  /** 麦克风输入通道意外关闭。 */
  VOICE_INPUT_DEVICE_CLOSED: "VOICE_INPUT_DEVICE_CLOSED",
  /** 麦克风的采样格式不在支持范围。 */
  VOICE_INPUT_SAMPLE_FORMAT_UNSUPPORTED: "VOICE_INPUT_SAMPLE_FORMAT_UNSUPPORTED",
  /** 处理跟不上采集，为免录音缺段已停止。 */
  VOICE_INPUT_BUFFER_OVERFLOW: "VOICE_INPUT_BUFFER_OVERFLOW",
  /** 系统没有允许本应用使用麦克风（macOS 隐私与安全性 › 麦克风被拒 / 受限，或没在授权框里允许）。 */
  VOICE_INPUT_PERMISSION_DENIED: "VOICE_INPUT_PERMISSION_DENIED",

  // ---- 听写专用 ----
  /** 录音编码成上传格式失败。 */
  VOICE_ASR_AUDIO_ENCODE_FAILED: "VOICE_ASR_AUDIO_ENCODE_FAILED",

  // ---- 转写服务（宿主 → DAB，听写与 Agent 转写工具共用） ----
  /** 转写服务不可用（5xx、上游不可用、登录里没有服务地址、没有支持该模式的模型）。 */
  VOICE_ASR_UNAVAILABLE: "VOICE_ASR_UNAVAILABLE",
  /** 连不上转写服务（网络错误、请求超时）。 */
  VOICE_ASR_NETWORK_FAILED: "VOICE_ASR_NETWORK_FAILED",
  /** 没有登录或登录已失效。 */
  VOICE_ASR_UNAUTHORIZED: "VOICE_ASR_UNAUTHORIZED",
  /** 转写服务没有开启。 */
  VOICE_ASR_DISABLED: "VOICE_ASR_DISABLED",
  /** 需要企业身份才能使用。 */
  VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED: "VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED",
  /** 公司作用域校验失败（不刷新登录、不登出）。 */
  VOICE_ASR_COMPANY_SCOPE_FAILED: "VOICE_ASR_COMPANY_SCOPE_FAILED",
  /** 指定的模型不存在（已刷新能力声明后仍找不到）。 */
  VOICE_ASR_MODEL_NOT_FOUND: "VOICE_ASR_MODEL_NOT_FOUND",
  /** 识别队列已满，重试后仍满。 */
  VOICE_ASR_QUEUE_FULL: "VOICE_ASR_QUEUE_FULL",
  /** 音频大小或时长超过上限。 */
  VOICE_ASR_AUDIO_TOO_LARGE: "VOICE_ASR_AUDIO_TOO_LARGE",
  /** 音频格式不支持。 */
  VOICE_ASR_FORMAT_UNSUPPORTED: "VOICE_ASR_FORMAT_UNSUPPORTED",
  /** 音频为空。 */
  VOICE_ASR_AUDIO_EMPTY: "VOICE_ASR_AUDIO_EMPTY",
  /** 上传被中断或长度不符，重提后仍失败。 */
  VOICE_ASR_UPLOAD_FAILED: "VOICE_ASR_UPLOAD_FAILED",
  /** 本机音频文件读不出来。 */
  VOICE_ASR_FILE_UNREADABLE: "VOICE_ASR_FILE_UNREADABLE",
  /** 识别任务不存在或已过期。 */
  VOICE_ASR_TASK_NOT_FOUND: "VOICE_ASR_TASK_NOT_FOUND",
  /** 识别失败（说明是服务端原文）。 */
  VOICE_ASR_TASK_FAILED: "VOICE_ASR_TASK_FAILED",
  /** 调用方取消了转写。 */
  VOICE_ASR_CANCELLED: "VOICE_ASR_CANCELLED",
  /** 等识别结果超时。 */
  VOICE_ASR_TIMEOUT: "VOICE_ASR_TIMEOUT",
  /** 服务端响应不符合契约。 */
  VOICE_ASR_PROTOCOL_FAILED: "VOICE_ASR_PROTOCOL_FAILED",
  /** 本地模型核心（Me）：语音供应商的地址还没被信任，去「模型与供应商」里信任后再用。 */
  VOICE_ASR_ORIGIN_NOT_TRUSTED: "VOICE_ASR_ORIGIN_NOT_TRUSTED",
} as const;

/**
 * `voice_input_event` 中 `kind = "transcribing"` 的 `code`：第 `segment` 段处在哪个阶段，依次为
 * 空（刚切出、排队）→ UPLOADING → WAITING → PROCESSING。对齐 `voice_input/codes.rs` 的
 * `TRANSCRIBING_CODE_*`。
 */
export const VOICE_TRANSCRIBING_CODE = {
  /** 正在上传录音。 */
  UPLOADING: "UPLOADING",
  /** 已提交，排队中（可以取消）。 */
  WAITING: "WAITING",
  /** 服务端已开始识别。 */
  PROCESSING: "PROCESSING",
} as const;

/**
 * `voice_input_event` 中 `kind = "final"` 的 `code`：说明这一段为什么切出来，不是错误码。
 * 用户主动停止时 `code` 为空。对齐 `voice_input/codes.rs` 的 `FINAL_CODE_*`。
 */
export const VOICE_FINAL_CODE = {
  /** 说完停顿达到阈值，自动切段。 */
  AUTO_STOP: "AUTO_STOP",
  /** 这一段达到单段时长上限，强制切段。 */
  MAX_DURATION: "MAX_DURATION",
} as const;

/**
 * `voice_input_event` 中 `kind = "countdown" / "finishing" / "ended"` 的 `code`：听写为什么（将要）
 * 自动结束，不是错误码。用户主动停止时 `code` 为空。对齐 `voice_input/codes.rs` 的 `END_CODE_*`。
 */
export const VOICE_END_CODE = {
  /** 太久没说话（打字也算有动静）。 */
  IDLE: "IDLE",
  /** 到了整个听写会话的时长上限。 */
  SESSION_LIMIT: "SESSION_LIMIT",
} as const;
