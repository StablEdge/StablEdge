//! 转写客户端（宿主 → DAB）的稳定错误码，与 [`super::AsrErrorKind`] 一一对应。
//!
//! 前端镜像在 `src/platform/voiceErrorCodes.ts`（经 `errorCodes.ts` 展开），登记见
//! `docs/error-codes.md`「语音输入」§46.2。听写与 Agent 转写工具共用这些码。

/// 转写服务不可用（兜底：5xx、服务端说上游不可用、租约里没有 DAB 地址）。
pub const VOICE_ASR_UNAVAILABLE: &str = "VOICE_ASR_UNAVAILABLE";
/// 连不上转写服务（网络错误、请求超时、租约临时取不到）。
pub const VOICE_ASR_NETWORK_FAILED: &str = "VOICE_ASR_NETWORK_FAILED";
/// 没有登录、登录已失效或需要先改密。
pub const VOICE_ASR_UNAUTHORIZED: &str = "VOICE_ASR_UNAUTHORIZED";
/// 转写服务没有开启（能力声明关闭，或服务端返回 ASR_DISABLED）。
pub const VOICE_ASR_DISABLED: &str = "VOICE_ASR_DISABLED";
/// 需要企业身份才能使用。
pub const VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED: &str = "VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED";
/// 公司作用域校验失败（502 COMPANY_SCOPE_*）；不刷新 token，也不登出。
pub const VOICE_ASR_COMPANY_SCOPE_FAILED: &str = "VOICE_ASR_COMPANY_SCOPE_FAILED";
/// 指定的模型不存在（已刷新能力声明后仍找不到）。
pub const VOICE_ASR_MODEL_NOT_FOUND: &str = "VOICE_ASR_MODEL_NOT_FOUND";
/// 识别队列已满，退避重提后仍满。
pub const VOICE_ASR_QUEUE_FULL: &str = "VOICE_ASR_QUEUE_FULL";
/// 音频超过上传上限。
pub const VOICE_ASR_AUDIO_TOO_LARGE: &str = "VOICE_ASR_AUDIO_TOO_LARGE";
/// 音频格式不支持（扩展名不在支持列表，或服务端返回 415）。
pub const VOICE_ASR_FORMAT_UNSUPPORTED: &str = "VOICE_ASR_FORMAT_UNSUPPORTED";
/// 音频为空。
pub const VOICE_ASR_AUDIO_EMPTY: &str = "VOICE_ASR_AUDIO_EMPTY";
/// 上传被中断或长度不符，重提后仍失败。
pub const VOICE_ASR_UPLOAD_FAILED: &str = "VOICE_ASR_UPLOAD_FAILED";
/// 本机音频文件读不出来。
pub const VOICE_ASR_FILE_UNREADABLE: &str = "VOICE_ASR_FILE_UNREADABLE";
/// 识别任务不存在或已过期（结束 30 分钟后查询即 404）。
pub const VOICE_ASR_TASK_NOT_FOUND: &str = "VOICE_ASR_TASK_NOT_FOUND";
/// 识别失败；`message` 是服务端原文。
pub const VOICE_ASR_TASK_FAILED: &str = "VOICE_ASR_TASK_FAILED";
/// 调用方取消了转写。
pub const VOICE_ASR_CANCELLED: &str = "VOICE_ASR_CANCELLED";
/// 等识别结果超时。
pub const VOICE_ASR_TIMEOUT: &str = "VOICE_ASR_TIMEOUT";
/// 服务端响应不符合契约（解析失败、模式非法等）。
pub const VOICE_ASR_PROTOCOL_FAILED: &str = "VOICE_ASR_PROTOCOL_FAILED";
/// 本地模型核心（Me）：语音供应商的地址还没被信任，要去「模型与供应商」里信任后再用。
pub const VOICE_ASR_ORIGIN_NOT_TRUSTED: &str = "VOICE_ASR_ORIGIN_NOT_TRUSTED";
