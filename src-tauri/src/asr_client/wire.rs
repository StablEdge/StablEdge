//! 转写接口的协议字符串（单一来源）。团队版走 DAB（契约见 DAB 仓库 `docs/api/desktop-asr.md`，
//! DAB 1e5ae01）；Me 走本地核心 `/v1/asr/*`（第二段对齐稿 v0.2 §2.6、§2.11）。

/// 接口前缀，接在租约的 `agent_backend_url` 后面。
pub const API_PREFIX: &str = "/api/v1/desktop-agent/asr";
pub const PATH_CAPABILITY: &str = "/capability";
pub const PATH_TASKS: &str = "/tasks";
/// 取消子路径，完整路径为 `/tasks/{task_id}/cancel`。
pub const PATH_CANCEL_SUFFIX: &str = "/cancel";

// ── 本地核心（Me）：前缀接在核心地址后面 ──
pub const CORE_API_PREFIX: &str = "/v1/asr";
pub const CORE_PATH_MODELS: &str = "/models";
/// 查询 `/task/{id}`、取消 `/task/cancel/{id}`；提交路径是 `/{mode}`。
pub const CORE_PATH_TASK: &str = "/task";
pub const CORE_PATH_CANCEL: &str = "/task/cancel";
/// 提交用 multipart：音频文件字段名；`model` / `language` 表单字段与 DAB 查询参数同名。
pub const CORE_FIELD_AUDIO: &str = "audio_file";
/// 用量归属头：值是调用来源，核心记成用量的 `purpose`。不用 `X-Usage-Tag`：核心把它按
/// `<会话>:<用途>` 拆，转写没有会话（MH `app/lite/guard.py::usage_attribution`）。
pub const HEADER_USAGE_PURPOSE: &str = "X-Usage-Purpose";

// ── 提交的查询参数 ──
pub const QUERY_FILENAME: &str = "filename";
pub const QUERY_MODE: &str = "mode";
pub const QUERY_MODEL: &str = "model";
pub const QUERY_LANGUAGE: &str = "language";

// ── 识别模式 ──
pub const MODE_TEXT: &str = "text";
pub const MODE_TEXT_SPK: &str = "text-spk";
pub const MODE_TEXT_SPK_TIME: &str = "text-spk-time";
// 没有「只带时间」的模式（MH 2e20786 定稿）：时间戳和说话人出自同一条流水线。

// 模型能力声明 `features` 的字段名（`diarization`、`segment_timestamps`）写在
// `parse::RawFeatures` 的 serde 字段上；MH 两个键都给、DAB 原样转出，缺省一律按不支持。

// ── 识别结果的形状（句子里只读整数毫秒 `start_ms` / `end_ms`；`start` / `end` 是显示字符串） ──
pub const RESULT_SENTENCES: &str = "sentences";
pub const RESULT_DIALOGUE: &str = "dialogue";
pub const RESULT_TEXT: &str = "text";

// ── 任务状态 ──
pub const STATUS_WAITING: &str = "waiting";
pub const STATUS_PROCESSING: &str = "processing";
pub const STATUS_COMPLETED: &str = "completed";
pub const STATUS_FAILED: &str = "failed";
pub const STATUS_CANCELLED: &str = "cancelled";

// ── capability 不可用原因 ──
pub const REASON_DISABLED: &str = "disabled";
pub const REASON_ENTERPRISE_IDENTITY_REQUIRED: &str = "enterprise_identity_required";
pub const REASON_NO_MODELS: &str = "no_models";
pub const REASON_UPSTREAM_UNAVAILABLE: &str = "upstream_unavailable";
/// 本地核心没有可用的语音模型（大写，核心节 §11.3），与 `no_models` 同义。
pub const REASON_NO_VOICE_MODEL: &str = "NO_VOICE_MODEL";

// ── 错误体 `detail.code` ──
pub const CODE_AUDIO_TOO_LARGE: &str = "ASR_AUDIO_TOO_LARGE";
pub const CODE_RAW_AUDIO_REQUIRED: &str = "ASR_RAW_AUDIO_REQUIRED";
pub const CODE_MODE_INVALID: &str = "ASR_MODE_INVALID";
pub const CODE_AUDIO_LENGTH_MISMATCH: &str = "ASR_AUDIO_LENGTH_MISMATCH";
pub const CODE_AUDIO_EMPTY: &str = "ASR_AUDIO_EMPTY";
pub const CODE_UPLOAD_ABORTED: &str = "ASR_UPLOAD_ABORTED";
pub const CODE_MODEL_NOT_FOUND: &str = "MODEL_NOT_FOUND";
pub const CODE_TASK_QUEUE_FULL: &str = "ASR_TASK_QUEUE_FULL";
pub const CODE_DISABLED: &str = "ASR_DISABLED";
pub const CODE_ENTERPRISE_IDENTITY_REQUIRED: &str = "ENTERPRISE_IDENTITY_REQUIRED";
pub const CODE_TASK_NOT_FOUND: &str = "ASR_TASK_NOT_FOUND";
/// 本地核心：语音供应商的 Key 都没被信任（503，不可重试），要用户去配置页信任地址。
pub const CODE_ORIGIN_NOT_TRUSTED: &str = "ORIGIN_NOT_TRUSTED";
/// 公司作用域校验失败（502）的前缀：不刷新 token，也不登出。
pub const CODE_COMPANY_SCOPE_PREFIX: &str = "COMPANY_SCOPE_";

// ── HTTP ──
pub const HTTP_OK: u16 = 200;
pub const HTTP_ACCEPTED: u16 = 202;
pub const HTTP_BAD_REQUEST: u16 = 400;
pub const HTTP_UNAUTHORIZED: u16 = 401;
pub const HTTP_FORBIDDEN: u16 = 403;
pub const HTTP_NOT_FOUND: u16 = 404;
pub const HTTP_PAYLOAD_TOO_LARGE: u16 = 413;
pub const HTTP_UNSUPPORTED_MEDIA_TYPE: u16 = 415;
pub const HTTP_TOO_MANY_REQUESTS: u16 = 429;
pub const HTTP_SERVER_ERROR_MIN: u16 = 500;
pub const HTTP_SUCCESS_MIN: u16 = 200;
pub const HTTP_SUCCESS_MAX: u16 = 299;

/// 服务端支持的上传格式（扩展名决定格式，不收 webm）与对应的 Content-Type。
pub const UPLOAD_FORMATS: &[(&str, &str)] = &[
    ("wav", "audio/wav"),
    ("mp3", "audio/mpeg"),
    ("flac", "audio/flac"),
    ("m4a", "audio/mp4"),
    ("aac", "audio/aac"),
    ("ogg", "audio/ogg"),
    ("opus", "audio/opus"),
];
