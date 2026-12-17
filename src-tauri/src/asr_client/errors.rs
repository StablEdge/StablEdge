//! 转写客户端的错误：调用方按 [`AsrErrorKind`] 分支，不比较字符串；`code()` 给出稳定码。

use super::codes;
use super::error_body;
use super::wire;
use crate::commands::error::SerializableError;
use crate::credentials::password_change_report;
use crate::credentials::password_change_required::HOST_ERROR_CODE as PASSWORD_CHANGE_REQUIRED_CODE;
use crate::credentials::LeaseError;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrErrorKind {
    Unavailable,
    Network,
    Unauthorized,
    /// UB / DAB 强制改密门禁：沿用凭据域的统一码，不归为未授权。
    PasswordChangeRequired,
    Disabled,
    EnterpriseIdentityRequired,
    CompanyScope,
    ModelNotFound,
    QueueFull,
    TooLarge,
    FormatUnsupported,
    AudioEmpty,
    UploadFailed,
    FileUnreadable,
    TaskNotFound,
    TaskFailed,
    Cancelled,
    Timeout,
    Protocol,
    /// 本地核心：语音供应商的地址还没被用户信任，重试无用。
    OriginNotTrusted,
}

impl AsrErrorKind {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unavailable => codes::VOICE_ASR_UNAVAILABLE,
            Self::Network => codes::VOICE_ASR_NETWORK_FAILED,
            Self::Unauthorized => codes::VOICE_ASR_UNAUTHORIZED,
            Self::PasswordChangeRequired => PASSWORD_CHANGE_REQUIRED_CODE,
            Self::Disabled => codes::VOICE_ASR_DISABLED,
            Self::EnterpriseIdentityRequired => codes::VOICE_ASR_ENTERPRISE_IDENTITY_REQUIRED,
            Self::CompanyScope => codes::VOICE_ASR_COMPANY_SCOPE_FAILED,
            Self::ModelNotFound => codes::VOICE_ASR_MODEL_NOT_FOUND,
            Self::QueueFull => codes::VOICE_ASR_QUEUE_FULL,
            Self::TooLarge => codes::VOICE_ASR_AUDIO_TOO_LARGE,
            Self::FormatUnsupported => codes::VOICE_ASR_FORMAT_UNSUPPORTED,
            Self::AudioEmpty => codes::VOICE_ASR_AUDIO_EMPTY,
            Self::UploadFailed => codes::VOICE_ASR_UPLOAD_FAILED,
            Self::FileUnreadable => codes::VOICE_ASR_FILE_UNREADABLE,
            Self::TaskNotFound => codes::VOICE_ASR_TASK_NOT_FOUND,
            Self::TaskFailed => codes::VOICE_ASR_TASK_FAILED,
            Self::Cancelled => codes::VOICE_ASR_CANCELLED,
            Self::Timeout => codes::VOICE_ASR_TIMEOUT,
            Self::Protocol => codes::VOICE_ASR_PROTOCOL_FAILED,
            Self::OriginNotTrusted => codes::VOICE_ASR_ORIGIN_NOT_TRUSTED,
        }
    }

    /// 稍后重试有可能成功（交给用户或上层决定，客户端自己的重试已经做过）。
    pub fn retryable(self) -> bool {
        matches!(
            self,
            Self::Unavailable
                | Self::Network
                | Self::QueueFull
                | Self::Timeout
                | Self::UploadFailed
        )
    }

    /// 轮询中可以忽略几次的瞬时错误。
    pub(crate) fn transient(self) -> bool {
        matches!(self, Self::Unavailable | Self::Network)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrError {
    pub kind: AsrErrorKind,
    /// 给人看的说明。不含音频、本机路径或 token。
    pub message: String,
    pub http_status: Option<u16>,
    pub retry_after: Option<Duration>,
}

impl AsrError {
    pub fn new(kind: AsrErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            http_status: None,
            retry_after: None,
        }
    }

    pub fn code(&self) -> &'static str {
        self.kind.code()
    }

    /// `CODE:说明`，供引擎线程按 `voice_input::codes::tagged` 的约定传错误。
    pub fn tagged(&self) -> String {
        format!("{}:{}", self.code(), self.message)
    }

    pub fn to_command_error(&self) -> SerializableError {
        if self.kind.retryable() {
            SerializableError::retryable(self.code(), self.message.clone())
        } else {
            SerializableError::new(self.code(), self.message.clone())
        }
    }

    pub(crate) fn cancelled() -> Self {
        Self::new(AsrErrorKind::Cancelled, "转写已取消")
    }
}

impl std::fmt::Display for AsrError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code(), self.message)
    }
}

impl std::error::Error for AsrError {}

/// 租约取不到时的映射：改密门禁保留统一码；临时失败按网络错误；其余（没登录、会话失效、
/// 切了账号）按未授权。
pub(crate) fn from_lease_error(error: &LeaseError) -> AsrError {
    let kind = match error {
        LeaseError::Transient(_) => AsrErrorKind::Network,
        LeaseError::PasswordChangeRequired(_) => AsrErrorKind::PasswordChangeRequired,
        _ => AsrErrorKind::Unauthorized,
    };
    AsrError::new(kind, error.to_string())
}

/// 真实响应入口：先交给改密门禁上报（命中即置位 broker 标志），再按 [`from_reply`] 映射。
pub(crate) fn from_http_reply(
    status: u16,
    body: &[u8],
    header_retry_after: Option<Duration>,
) -> AsrError {
    if password_change_report::rejected(status, &String::from_utf8_lossy(body)) {
        let mut error = AsrError::new(AsrErrorKind::PasswordChangeRequired, "需要先修改密码");
        error.http_status = Some(status);
        return error;
    }
    from_reply(status, body, header_retry_after)
}

/// 非 2xx 响应 → 错误。先看错误码（两种响应体形状见 [`error_body`]），没有码再按状态码兜底。
pub(crate) fn from_reply(
    status: u16,
    body: &[u8],
    header_retry_after: Option<Duration>,
) -> AsrError {
    let detail = error_body::parse(body);
    let code = detail.code.as_deref().unwrap_or_default();
    let kind = kind_for_code(code).unwrap_or_else(|| kind_for_status(status));
    let message = detail
        .message
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| format!("转写服务返回 HTTP {status}"));
    let retry_after = detail
        .retry_after
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
        .map(Duration::from_secs_f64)
        .or(header_retry_after);
    AsrError {
        kind,
        message,
        http_status: Some(status),
        retry_after,
    }
}

fn kind_for_code(code: &str) -> Option<AsrErrorKind> {
    if code.starts_with(wire::CODE_COMPANY_SCOPE_PREFIX) {
        return Some(AsrErrorKind::CompanyScope);
    }
    Some(match code {
        wire::CODE_AUDIO_TOO_LARGE => AsrErrorKind::TooLarge,
        wire::CODE_RAW_AUDIO_REQUIRED => AsrErrorKind::FormatUnsupported,
        wire::CODE_MODE_INVALID => AsrErrorKind::Protocol,
        wire::CODE_AUDIO_LENGTH_MISMATCH | wire::CODE_UPLOAD_ABORTED => AsrErrorKind::UploadFailed,
        wire::CODE_AUDIO_EMPTY => AsrErrorKind::AudioEmpty,
        wire::CODE_MODEL_NOT_FOUND => AsrErrorKind::ModelNotFound,
        wire::CODE_TASK_QUEUE_FULL => AsrErrorKind::QueueFull,
        wire::CODE_DISABLED => AsrErrorKind::Disabled,
        wire::CODE_ENTERPRISE_IDENTITY_REQUIRED => AsrErrorKind::EnterpriseIdentityRequired,
        wire::CODE_TASK_NOT_FOUND => AsrErrorKind::TaskNotFound,
        wire::CODE_ORIGIN_NOT_TRUSTED => AsrErrorKind::OriginNotTrusted,
        _ => return None,
    })
}

fn kind_for_status(status: u16) -> AsrErrorKind {
    match status {
        wire::HTTP_UNAUTHORIZED | wire::HTTP_FORBIDDEN => AsrErrorKind::Unauthorized,
        wire::HTTP_NOT_FOUND => AsrErrorKind::TaskNotFound,
        wire::HTTP_PAYLOAD_TOO_LARGE => AsrErrorKind::TooLarge,
        wire::HTTP_UNSUPPORTED_MEDIA_TYPE => AsrErrorKind::FormatUnsupported,
        wire::HTTP_TOO_MANY_REQUESTS => AsrErrorKind::QueueFull,
        status if status >= wire::HTTP_SERVER_ERROR_MIN => AsrErrorKind::Unavailable,
        _ => AsrErrorKind::Protocol,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16, body: &str) -> AsrError {
        from_reply(status, body.as_bytes(), None)
    }

    #[test]
    fn detail_code_wins_over_status() {
        let error = reply(
            503,
            r#"{"detail":{"code":"ASR_TASK_QUEUE_FULL","message":"满了","retry_after":2}}"#,
        );
        assert_eq!(error.kind, AsrErrorKind::QueueFull);
        assert_eq!(error.message, "满了");
        assert_eq!(error.retry_after, Some(Duration::from_secs(2)));
        assert_eq!(error.http_status, Some(503));
        assert_eq!(
            reply(503, r#"{"detail":{"code":"ASR_DISABLED"}}"#).kind,
            AsrErrorKind::Disabled
        );
        assert_eq!(
            reply(404, r#"{"detail":{"code":"MODEL_NOT_FOUND"}}"#).kind,
            AsrErrorKind::ModelNotFound
        );
    }

    #[test]
    fn company_scope_codes_are_matched_by_prefix() {
        let error = reply(502, r#"{"detail":{"code":"COMPANY_SCOPE_MISMATCH"}}"#);
        assert_eq!(error.kind, AsrErrorKind::CompanyScope);
        assert_eq!(error.code(), codes::VOICE_ASR_COMPANY_SCOPE_FAILED);
    }

    #[test]
    fn core_common_response_errors_are_mapped_by_error_code() {
        let error = reply(
            503,
            r#"{"success":false,"error_code":"ORIGIN_NOT_TRUSTED","message":"去信任","retryable":false}"#,
        );
        assert_eq!(error.kind, AsrErrorKind::OriginNotTrusted);
        assert!(!error.kind.retryable());
        assert_eq!(error.message, "去信任");
        let queue = from_reply(
            503,
            br#"{"error_code":"ASR_TASK_QUEUE_FULL"}"#,
            Some(Duration::from_secs(2)),
        );
        assert_eq!(queue.kind, AsrErrorKind::QueueFull);
        assert_eq!(queue.retry_after, Some(Duration::from_secs(2)));
    }

    #[test]
    fn upload_aborts_are_grouped_for_resubmission() {
        for code in [wire::CODE_UPLOAD_ABORTED, wire::CODE_AUDIO_LENGTH_MISMATCH] {
            let body = format!(r#"{{"detail":{{"code":"{code}"}}}}"#);
            assert_eq!(reply(400, &body).kind, AsrErrorKind::UploadFailed);
        }
        assert_eq!(
            reply(400, r#"{"detail":{"code":"ASR_AUDIO_EMPTY"}}"#).kind,
            AsrErrorKind::AudioEmpty
        );
    }

    #[test]
    fn status_fallbacks_cover_bodies_without_code() {
        assert_eq!(reply(401, "").kind, AsrErrorKind::Unauthorized);
        assert_eq!(reply(413, "not json").kind, AsrErrorKind::TooLarge);
        assert_eq!(reply(415, "{}").kind, AsrErrorKind::FormatUnsupported);
        assert_eq!(reply(500, "").kind, AsrErrorKind::Unavailable);
        assert_eq!(reply(418, "").kind, AsrErrorKind::Protocol);
        let plain = reply(400, r#"{"detail":"bad"}"#);
        assert_eq!(plain.message, "bad");
        assert!(reply(500, "").message.contains("500"));
    }

    #[test]
    fn header_retry_after_is_a_fallback() {
        let error = from_reply(503, b"{}", Some(Duration::from_secs(3)));
        assert_eq!(error.retry_after, Some(Duration::from_secs(3)));
    }

    #[test]
    fn every_kind_has_a_distinct_voice_asr_code() {
        use AsrErrorKind::*;
        // PasswordChangeRequired 沿用凭据域的统一码，不在 VOICE_ASR_* 里。
        assert_eq!(PasswordChangeRequired.code(), PASSWORD_CHANGE_REQUIRED_CODE);
        let kinds = [
            Unavailable,
            Network,
            Unauthorized,
            Disabled,
            EnterpriseIdentityRequired,
            CompanyScope,
            ModelNotFound,
            QueueFull,
            TooLarge,
            FormatUnsupported,
            AudioEmpty,
            UploadFailed,
            FileUnreadable,
            TaskNotFound,
            TaskFailed,
            Cancelled,
            Timeout,
            Protocol,
            OriginNotTrusted,
        ];
        let codes: std::collections::HashSet<_> = kinds.iter().map(|kind| kind.code()).collect();
        assert_eq!(codes.len(), kinds.len());
        assert!(codes.iter().all(|code| code.starts_with("VOICE_ASR_")));
    }

    #[test]
    fn tagged_and_command_error_keep_code_and_retryability() {
        let error = AsrError::new(AsrErrorKind::QueueFull, "满");
        assert_eq!(
            error.tagged(),
            format!("{}:满", codes::VOICE_ASR_QUEUE_FULL)
        );
        assert!(error.to_command_error().retryable);
        assert!(
            !AsrError::new(AsrErrorKind::Disabled, "关")
                .to_command_error()
                .retryable
        );
    }

    #[test]
    fn lease_errors_map_to_unauthorized_or_network() {
        assert_eq!(
            from_lease_error(&LeaseError::NotAuthenticated).kind,
            AsrErrorKind::Unauthorized
        );
        assert_eq!(
            from_lease_error(&LeaseError::Transient("x".into())).kind,
            AsrErrorKind::Network
        );
        assert_eq!(
            from_lease_error(&password_change_report::lease_error()).kind,
            AsrErrorKind::PasswordChangeRequired
        );
    }
}
