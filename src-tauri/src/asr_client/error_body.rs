//! 非 2xx 响应体里的错误码、说明与重试间隔。两种形状都认（第二段对齐稿 v0.2 §2.6）：
//! - 本地核心 CommonResponse：顶层 `{error_code, message, retryable?}`，重试间隔只在
//!   `Retry-After` 头里；
//! - DAB：`{detail:{code, message, retry_after}}`，`detail` 也可能只是一句字符串。
//!
//! 两种都有时以 `detail` 为准（DAB 的形状更具体）。

use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
struct ErrorEnvelope {
    #[serde(default)]
    detail: Option<serde_json::Value>,
    #[serde(default)]
    error_code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct ErrorDetail {
    #[serde(default)]
    pub(super) code: Option<String>,
    #[serde(default)]
    pub(super) message: Option<String>,
    #[serde(default)]
    pub(super) retry_after: Option<f64>,
}

/// 读出错误详情；正文不是 JSON 或没有可认的字段时返回全空。
pub(super) fn parse(body: &[u8]) -> ErrorDetail {
    let envelope: ErrorEnvelope = serde_json::from_slice(body).unwrap_or_default();
    match envelope.detail {
        Some(serde_json::Value::String(message)) => ErrorDetail {
            message: Some(message),
            ..Default::default()
        },
        Some(value) => serde_json::from_value(value).unwrap_or_default(),
        None => ErrorDetail {
            code: envelope.error_code,
            message: envelope.message,
            retry_after: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn common_response_shape_is_read_from_the_top_level() {
        let detail = parse(
            br#"{"success":false,"error_code":"ORIGIN_NOT_TRUSTED","message":"m","retryable":false}"#,
        );
        assert_eq!(detail.code.as_deref(), Some("ORIGIN_NOT_TRUSTED"));
        assert_eq!(detail.message.as_deref(), Some("m"));
        assert_eq!(detail.retry_after, None);
    }

    #[test]
    fn dab_detail_wins_and_plain_strings_are_messages() {
        let detail =
            parse(br#"{"detail":{"code":"ASR_DISABLED","retry_after":2},"error_code":"X"}"#);
        assert_eq!(detail.code.as_deref(), Some("ASR_DISABLED"));
        assert_eq!(detail.retry_after, Some(2.0));
        let plain = parse(br#"{"detail":"bad"}"#);
        assert_eq!(plain.message.as_deref(), Some("bad"));
        assert!(parse(b"not json").code.is_none());
    }
}
