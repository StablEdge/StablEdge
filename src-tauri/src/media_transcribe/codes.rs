//! 音视频转写（Agent 工具 `transcribe_media`）的宿主错误码。
//!
//! 网关错误体 `error.code` 里带这些码，sidecar `transcribe_media` 工具原样转给模型，
//! 登记见 `docs/error-codes.md` §47「音视频转写」。和听写的 `VOICE_*` 分属两段，互不复用。

// ── 前置条件 ──
/// 当前账号没有开通语音识别（能力声明为关闭）；原因码放在 `asr_code`。
pub const MEDIA_TRANSCRIBE_DISABLED: &str = "MEDIA_TRANSCRIBE_DISABLED";
/// 已开通，各项能力也有模型声明，但没有一个模型同时支持所需的组合（或服务没声明该模式）。
pub const MEDIA_TRANSCRIBE_MODE_UNSUPPORTED: &str = "MEDIA_TRANSCRIBE_MODE_UNSUPPORTED";
/// 要了说话人，但没有模型声明 `features.diarization`；上传前就失败。
pub const MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED: &str =
    "MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED";
/// 要了时间戳（或 srt / vtt / json），但没有模型声明 `features.segment_timestamps`；上传前就失败。
pub const MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED: &str = "MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED";
/// 参数不合法（开关、导出格式、裁剪时间、语言等）。
pub const MEDIA_TRANSCRIBE_INVALID_ARGUMENT: &str = "MEDIA_TRANSCRIBE_INVALID_ARGUMENT";
/// 源文件不存在。
pub const MEDIA_TRANSCRIBE_FILE_NOT_FOUND: &str = "MEDIA_TRANSCRIBE_FILE_NOT_FOUND";
/// 源路径不是普通文件（目录、设备等）。
pub const MEDIA_TRANSCRIBE_NOT_A_FILE: &str = "MEDIA_TRANSCRIBE_NOT_A_FILE";

// ── 媒体处理（随包 ffmpeg） ──
/// 安装目录里找不到随包的 ffmpeg。
pub const MEDIA_TRANSCRIBE_FFMPEG_MISSING: &str = "MEDIA_TRANSCRIBE_FFMPEG_MISSING";
/// 文件格式无法识别或已损坏（ffmpeg 读不了）。
pub const MEDIA_TRANSCRIBE_UNREADABLE: &str = "MEDIA_TRANSCRIBE_UNREADABLE";
/// 文件里没有音轨。
pub const MEDIA_TRANSCRIBE_NO_AUDIO: &str = "MEDIA_TRANSCRIBE_NO_AUDIO";
/// 整段音频几乎没有声音，不提交识别（识别服务对纯静音会直接失败）。
pub const MEDIA_TRANSCRIBE_NO_SPEECH: &str = "MEDIA_TRANSCRIBE_NO_SPEECH";
/// 裁剪起点落在媒体时长之外。
pub const MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE: &str = "MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE";
/// 时长超过单次转写上限。
pub const MEDIA_TRANSCRIBE_TOO_LONG: &str = "MEDIA_TRANSCRIBE_TOO_LONG";
/// 模型声明的格式里没有宿主能产出的格式。
pub const MEDIA_TRANSCRIBE_FORMAT_UNSUPPORTED: &str = "MEDIA_TRANSCRIBE_FORMAT_UNSUPPORTED";
/// 转码后的分段仍超过模型或服务的单文件上限。
pub const MEDIA_TRANSCRIBE_SEGMENT_TOO_LARGE: &str = "MEDIA_TRANSCRIBE_SEGMENT_TOO_LARGE";
/// ffmpeg 启动失败或异常退出。
pub const MEDIA_TRANSCRIBE_FFMPEG_FAILED: &str = "MEDIA_TRANSCRIBE_FFMPEG_FAILED";
/// ffmpeg 长时间没有进度，或超过总时限。
pub const MEDIA_TRANSCRIBE_FFMPEG_TIMEOUT: &str = "MEDIA_TRANSCRIBE_FFMPEG_TIMEOUT";
/// 宿主临时目录建不起来或写不进去。
pub const MEDIA_TRANSCRIBE_TEMP_FAILED: &str = "MEDIA_TRANSCRIBE_TEMP_FAILED";

// ── 识别与结果 ──
/// 识别失败；`asr_code` 带 `asr_client` 的错误码，`message` 是它的原文案。
pub const MEDIA_TRANSCRIBE_ASR_FAILED: &str = "MEDIA_TRANSCRIBE_ASR_FAILED";
/// 用户停止了本轮，转写已取消。
pub const MEDIA_TRANSCRIBE_CANCELLED: &str = "MEDIA_TRANSCRIBE_CANCELLED";
/// 整个转写超过总时限（`JOB_TOTAL_TIMEOUT`）。
pub const MEDIA_TRANSCRIBE_TIMEOUT: &str = "MEDIA_TRANSCRIBE_TIMEOUT";
/// 识别结果写进文件失败（磁盘、只读等）；不单独作为失败返回，而是放在成功结果的
/// `save_error` 里，同时把全文直接回给 Agent，识别结果不丢。
pub const MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED: &str = "MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED";
/// 识别结果缺少某个导出格式必需的信息（srt / vtt 一句带时间的都没有）；只出现在成功结果的
/// `export_errors` 里，其他格式和正文照常返回。
pub const MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE: &str = "MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE";
/// 宿主内部错误（应用尚未就绪、后台任务异常退出）。
pub const MEDIA_TRANSCRIBE_INTERNAL: &str = "MEDIA_TRANSCRIBE_INTERNAL";
