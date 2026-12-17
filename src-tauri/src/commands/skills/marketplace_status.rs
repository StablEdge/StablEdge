//! `skill_marketplace_*` 远端非 2xx 响应的错误归类（Q-91 C 从 [`super::marketplace`] 下沉）。
//!
//! UB 强制改密门禁（403 + 4223）交给 `credentials::password_change_report::rejected` 判定并上报
//! broker（宿主标志置真、前端转去改密页），本次失败打上改密标记，经 [`marketplace_err`] 报成
//! `CREDENTIAL_PASSWORD_CHANGE_REQUIRED`；其余状态照旧报 `SKILL_MARKETPLACE_OP_FAILED`，消息为
//! 响应体 `error` 字段（缺省用调用方给的兜底文案）加 HTTP 状态。

use crate::commands::error::SerializableError;
use crate::commands::skills::types::marketplace_err;
use crate::credentials::{password_change_report, password_change_required};
use reqwest::StatusCode;

/// 市场接口失败响应体里的原因字段。
const BODY_ERROR_FIELD: &str = "error";

/// 读完失败响应并归类；调用方已确认状态非 2xx。
pub(super) async fn status_err(
    op_step: &str,
    response: reqwest::Response,
    fallback: &str,
) -> SerializableError {
    let status = response.status();
    let raw = response.text().await.unwrap_or_default();
    classify(op_step, status, &raw, fallback)
}

fn classify(op_step: &str, status: StatusCode, raw: &str, fallback: &str) -> SerializableError {
    if password_change_report::rejected(status.as_u16(), raw) {
        let message =
            password_change_required::tag_message(password_change_required::HOST_ERROR_MESSAGE);
        return marketplace_err(op_step, message);
    }
    let reason = serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|body| body.get(BODY_ERROR_FIELD)?.as_str().map(str::to_string))
        .unwrap_or_else(|| fallback.to_string());
    marketplace_err(op_step, format!("{reason} ({status})"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::skills::types::codes::MARKETPLACE_OP_FAILED;
    use password_change_required::HOST_ERROR_CODE;

    const OP_STEP: &str = "skill_marketplace_install.status";
    const FALLBACK: &str = "fallback";

    #[test]
    fn ub_and_dab_4223_map_to_the_host_password_change_code() {
        let ub = r#"{"code":4223,"message":"password change required","data":{"error":"PASSWORD_CHANGE_REQUIRED"}}"#;
        let dab = r#"{"detail":{"code":4223,"dab_code":"ENTITLEMENT_UNAVAILABLE"}}"#;
        for raw in [ub, dab] {
            let error = classify(OP_STEP, StatusCode::FORBIDDEN, raw, FALLBACK);
            assert_eq!(error.code, HOST_ERROR_CODE);
            assert!(!error.retryable);
            assert!(error.message.starts_with(OP_STEP));
        }
    }

    #[test]
    fn plain_403_keeps_the_marketplace_code_and_reason() {
        let raw = r#"{"error":"forbidden by scope"}"#;
        let error = classify(OP_STEP, StatusCode::FORBIDDEN, raw, FALLBACK);
        assert_eq!(error.code, MARKETPLACE_OP_FAILED);
        assert!(error.message.contains("forbidden by scope"));
        assert!(error.message.contains("403"));
    }

    #[test]
    fn non_forbidden_or_unparsable_body_falls_back() {
        let ub = r#"{"code":4223,"data":{"error":"PASSWORD_CHANGE_REQUIRED"}}"#;
        let not_forbidden = classify(OP_STEP, StatusCode::UNAUTHORIZED, ub, FALLBACK);
        assert_eq!(not_forbidden.code, MARKETPLACE_OP_FAILED);
        let html = classify(
            OP_STEP,
            StatusCode::FORBIDDEN,
            "<html>forbidden</html>",
            FALLBACK,
        );
        assert_eq!(html.code, MARKETPLACE_OP_FAILED);
        assert!(html.message.contains(FALLBACK));
    }
}
