//! 转写失败：宿主错误码 + 给人看的说明；识别阶段失败时另带 `asr_client` 的原码（不另起别名）。
//!
//! 网关错误体形如 `{success: false, error: {code, message, asr_code?, retryable}}`，sidecar
//! 按 `code` 分支，不解析 `message`。说明里不带本机路径、文件名或识别出的文字。

use axum::http::StatusCode;
use serde::Serialize;

use super::codes;
use super::ffmpeg::FfmpegError;
use super::plan::PlanError;
use crate::asr_client::{AsrError, AsrErrorKind};

/// 本轮被用户停止时的状态码（沿用 nginx 的「客户端已断开」约定；这时 sidecar 已不在等）。
const CLIENT_CLOSED_REQUEST: u16 = 499;

const MESSAGE_DISABLED: &str = "语音识别未开通：当前账号还没有开通语音识别，请联系管理员开通";
const MESSAGE_ENTERPRISE_REQUIRED: &str = "语音识别未开通：需要以企业身份登录后才能使用";
const MESSAGE_UNAVAILABLE: &str = "语音识别暂时不可用，请稍后再试";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct JobError {
    pub code: &'static str,
    pub message: String,
    /// 识别阶段失败时 `asr_client` 的稳定码（`VOICE_ASR_*` 或凭据域的改密码）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asr_code: Option<&'static str>,
    /// 稍后重试有可能成功。
    pub retryable: bool,
}

impl JobError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            asr_code: None,
            retryable: false,
        }
    }

    fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }

    pub(crate) fn cancelled() -> Self {
        Self::new(codes::MEDIA_TRANSCRIBE_CANCELLED, "转写已取消")
    }

    pub(crate) fn timed_out() -> Self {
        Self::new(codes::MEDIA_TRANSCRIBE_TIMEOUT, "转写超过总时限，已停止").retryable()
    }

    pub(crate) fn internal(message: impl Into<String>) -> Self {
        Self::new(codes::MEDIA_TRANSCRIBE_INTERNAL, message).retryable()
    }

    /// 识别阶段的失败：取消归为本模块的取消，其余原码放进 `asr_code`。
    pub(crate) fn from_asr(error: &AsrError) -> Self {
        if error.kind == AsrErrorKind::Cancelled {
            return Self::cancelled();
        }
        Self {
            code: codes::MEDIA_TRANSCRIBE_ASR_FAILED,
            message: error.message.clone(),
            asr_code: Some(error.code()),
            retryable: error.kind.retryable(),
        }
    }

    /// 能力声明为关闭：给出明确的「未开通」，原因码放进 `asr_code`。
    pub(crate) fn disabled(reason: &AsrError) -> Self {
        let (message, retryable) = match reason.kind {
            AsrErrorKind::Disabled => (MESSAGE_DISABLED, false),
            AsrErrorKind::EnterpriseIdentityRequired => (MESSAGE_ENTERPRISE_REQUIRED, false),
            _ => (MESSAGE_UNAVAILABLE, true),
        };
        Self {
            code: codes::MEDIA_TRANSCRIBE_DISABLED,
            message: message.to_string(),
            asr_code: Some(reason.code()),
            retryable,
        }
    }

    /// 没有模型同时支持所需的组合（单项能力都有声明）。
    pub(crate) fn mode_unsupported(speakers: bool, timestamps: bool) -> Self {
        let wanted = match (speakers, timestamps) {
            (false, false) => "纯文本",
            (true, false) => "区分说话人",
            (false, true) => "带时间戳",
            (true, true) => "同时区分说话人和带时间戳",
        };
        Self::new(
            codes::MEDIA_TRANSCRIBE_MODE_UNSUPPORTED,
            format!("已开通的语音识别没有模型支持「{wanted}」，可减少要求后重试"),
        )
    }

    pub(crate) fn diarization_unsupported() -> Self {
        Self::new(
            codes::MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED,
            "当前语音识别服务不支持区分说话人，可去掉 speakers 重试",
        )
    }

    pub(crate) fn timestamps_unsupported() -> Self {
        Self::new(
            codes::MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED,
            "当前语音识别服务给不出时间戳，可去掉 timestamps，导出改用 txt 或 md",
        )
    }

    pub(crate) fn from_ffmpeg(error: &FfmpegError) -> Self {
        match error {
            FfmpegError::Stalled | FfmpegError::TimedOut => Self::new(
                codes::MEDIA_TRANSCRIBE_FFMPEG_TIMEOUT,
                "处理音频超时，文件可能已损坏或过大",
            ),
            FfmpegError::Spawn(io) | FfmpegError::Io(io) => {
                // 只记错误类别：io::Error 的文字可能带路径。
                tracing::warn!(kind = ?io.kind(), "media transcribe ffmpeg io failed");
                Self::new(
                    codes::MEDIA_TRANSCRIBE_FFMPEG_FAILED,
                    "无法运行随包的 ffmpeg",
                )
            }
        }
    }

    pub(crate) fn ffmpeg_missing() -> Self {
        Self::new(
            codes::MEDIA_TRANSCRIBE_FFMPEG_MISSING,
            "缺少随包的 ffmpeg，请重新安装应用",
        )
    }

    pub(crate) fn unreadable() -> Self {
        Self::new(
            codes::MEDIA_TRANSCRIBE_UNREADABLE,
            "无法读取这个文件，格式不支持或已损坏",
        )
    }

    pub(crate) fn segment_too_large() -> Self {
        Self::new(
            codes::MEDIA_TRANSCRIBE_SEGMENT_TOO_LARGE,
            "转码后的音频仍超过识别服务的单文件上限",
        )
    }

    pub(crate) fn from_plan(error: PlanError) -> Self {
        match error {
            PlanError::FormatUnsupported => Self::new(
                codes::MEDIA_TRANSCRIBE_FORMAT_UNSUPPORTED,
                "已开通的语音识别不接受宿主能产出的音频格式",
            ),
            PlanError::TooLong { max_seconds } => Self::new(
                codes::MEDIA_TRANSCRIBE_TOO_LONG,
                format!(
                    "媒体时长超过单次转写上限（{} 分钟）",
                    (max_seconds / 60.0).round()
                ),
            ),
            PlanError::InvalidDuration => Self::unreadable(),
        }
    }

    /// 上传前的本机核对失败：超限、格式不收归到本模块的码，其余按识别失败。
    pub(crate) fn from_upload_check(error: &AsrError) -> Self {
        match error.kind {
            AsrErrorKind::TooLarge => Self::segment_too_large(),
            AsrErrorKind::FormatUnsupported => Self::from_plan(PlanError::FormatUnsupported),
            _ => Self::from_asr(error),
        }
    }

    pub(crate) fn status(&self) -> StatusCode {
        match self.code {
            codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT => StatusCode::BAD_REQUEST,
            codes::MEDIA_TRANSCRIBE_FILE_NOT_FOUND => StatusCode::NOT_FOUND,
            codes::MEDIA_TRANSCRIBE_DISABLED
            | codes::MEDIA_TRANSCRIBE_MODE_UNSUPPORTED
            | codes::MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED
            | codes::MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED => StatusCode::FORBIDDEN,
            codes::MEDIA_TRANSCRIBE_NOT_A_FILE
            | codes::MEDIA_TRANSCRIBE_UNREADABLE
            | codes::MEDIA_TRANSCRIBE_NO_AUDIO
            | codes::MEDIA_TRANSCRIBE_NO_SPEECH
            | codes::MEDIA_TRANSCRIBE_TOO_LONG
            | codes::MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE
            | codes::MEDIA_TRANSCRIBE_FORMAT_UNSUPPORTED
            | codes::MEDIA_TRANSCRIBE_SEGMENT_TOO_LARGE => StatusCode::UNPROCESSABLE_ENTITY,
            codes::MEDIA_TRANSCRIBE_FFMPEG_TIMEOUT | codes::MEDIA_TRANSCRIBE_TIMEOUT => {
                StatusCode::GATEWAY_TIMEOUT
            }
            codes::MEDIA_TRANSCRIBE_ASR_FAILED => StatusCode::BAD_GATEWAY,
            codes::MEDIA_TRANSCRIBE_CANCELLED => {
                StatusCode::from_u16(CLIENT_CLOSED_REQUEST).unwrap_or(StatusCode::BAD_REQUEST)
            }
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    /// 网关错误体。
    pub(crate) fn body(&self) -> serde_json::Value {
        serde_json::json!({ "success": false, "error": self })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asr_failures_keep_the_client_code_without_aliasing() {
        let timeout = AsrError::new(AsrErrorKind::Timeout, "等待识别结果超时");
        let error = JobError::from_asr(&timeout);
        assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_ASR_FAILED);
        assert_eq!(error.asr_code, Some(AsrErrorKind::Timeout.code()));
        assert!(error.retryable);
        assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
        let cancelled = JobError::from_asr(&AsrError::new(AsrErrorKind::Cancelled, "x"));
        assert_eq!(cancelled, JobError::cancelled());
        assert_eq!(cancelled.status().as_u16(), CLIENT_CLOSED_REQUEST);
    }

    #[test]
    fn disabled_capability_says_not_enabled_and_keeps_the_reason() {
        let off = JobError::disabled(&AsrError::new(AsrErrorKind::Disabled, "off"));
        assert_eq!(off.code, codes::MEDIA_TRANSCRIBE_DISABLED);
        assert!(off.message.contains("语音识别未开通"));
        assert_eq!(off.asr_code, Some(AsrErrorKind::Disabled.code()));
        assert!(!off.retryable);
        assert_eq!(off.status(), StatusCode::FORBIDDEN);
        let down = JobError::disabled(&AsrError::new(AsrErrorKind::Unavailable, "down"));
        assert!(down.retryable);
    }

    #[test]
    fn body_has_the_gateway_error_shape() {
        let body = JobError::new(codes::MEDIA_TRANSCRIBE_NO_AUDIO, "没有音轨").body();
        assert_eq!(body["success"], false);
        assert_eq!(body["error"]["code"], codes::MEDIA_TRANSCRIBE_NO_AUDIO);
        assert!(body["error"].get("asr_code").is_none());
        let stalled = JobError::from_ffmpeg(&FfmpegError::Stalled);
        assert_eq!(stalled.status(), StatusCode::GATEWAY_TIMEOUT);
    }

    #[test]
    fn unsupported_capabilities_fail_before_upload_and_are_not_retryable() {
        for error in [
            JobError::diarization_unsupported(),
            JobError::timestamps_unsupported(),
            JobError::mode_unsupported(true, true),
        ] {
            assert_eq!(error.status(), StatusCode::FORBIDDEN);
            assert!(!error.retryable);
        }
        let trim = JobError::new(codes::MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE, "x");
        assert_eq!(trim.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[test]
    fn plan_errors_and_service_limit_mapping() {
        let too_long = PlanError::TooLong {
            max_seconds: 14_400.0,
        };
        let code = |error: JobError| error.code;
        assert_eq!(
            code(JobError::from_plan(too_long)),
            codes::MEDIA_TRANSCRIBE_TOO_LONG
        );
        assert_eq!(
            code(JobError::from_plan(PlanError::FormatUnsupported)),
            codes::MEDIA_TRANSCRIBE_FORMAT_UNSUPPORTED
        );
        let too_large = AsrError::new(AsrErrorKind::TooLarge, "x");
        assert_eq!(
            code(JobError::from_upload_check(&too_large)),
            codes::MEDIA_TRANSCRIBE_SEGMENT_TOO_LARGE
        );
    }
}
