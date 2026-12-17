//! UB 首次登录强制改密门禁（Q-91）的宿主侧识别。
//!
//! 门禁打开且账号需要改密时，UB 只放行 `users` 的 `change_password` / `refresh` / `logout` /
//! `me` / `send_phone_code`，其余请求返回 HTTP 403 + 业务码 4223。两种信封：
//! - UB 直连：`{"code":4223,"message":…,"data":{"error":"PASSWORD_CHANGE_REQUIRED",…}}`；
//! - 经 DAB 转发：`{"detail":{"code":4223,"error":"PASSWORD_CHANGE_REQUIRED","dab_code":…}}`，
//!   生产环境可能只带 `code`。
//!
//! 判定以 403 为前提，`code == 4223` 为主、`error == PASSWORD_CHANGE_REQUIRED` 为辅，不看
//! `dab_code`。这**不是**会话失效：不走 refresh、不登出、不清 keyring，只把宿主持有的
//! 「需要改密」标志置真，由前端挡在改密页（docs/error-codes.md §40）。

use super::userbackend::code::PASSWORD_CHANGE_REQUIRED;

/// 信封 `error` 字段的取值。与前端、Sidecar `ERROR_PASSWORD_CHANGE_REQUIRED` 同源，改动需同步三处。
pub const ERROR_PASSWORD_CHANGE_REQUIRED: &str = "PASSWORD_CHANGE_REQUIRED";

/// 门禁拒绝的 HTTP 状态。是 403 而不是 401：会话仍然有效。
pub const HTTP_FORBIDDEN: u16 = 403;

/// 宿主对外报出的统一失败 code（租约、宿主命令、Security Gateway 路由共用）。
pub const HOST_ERROR_CODE: &str = "CREDENTIAL_PASSWORD_CHANGE_REQUIRED";

/// 宿主对外报出的失败说明（只进日志与错误详情，前端按 code 选文案）。
pub const HOST_ERROR_MESSAGE: &str = "password change required before this request";

/// `op=login` / `op=refresh` / `op=me` 响应 `data` 里的标志字段（库内标志 AND 服务端开关）。
pub const RESPONSE_FLAG_FIELD: &str = "must_change_password";

/// UB 信封里放失败详情的字段（`data`）。
const ENVELOPE_UB_CONTAINER: &str = "data";
/// DAB 信封里放失败详情的字段（`detail`）。
const ENVELOPE_DAB_CONTAINER: &str = "detail";
const ENVELOPE_CODE_FIELD: &str = "code";
const ENVELOPE_ERROR_FIELD: &str = "error";

/// 失败详情里的原因标记前缀；与 `password_changed` 的 `error=PASSWORD_CHANGED` 同形。
const ERROR_TAG_PREFIX: &str = "error=";

fn code_matches(container: &serde_json::Value) -> bool {
    container
        .get(ENVELOPE_CODE_FIELD)
        .and_then(serde_json::Value::as_i64)
        == Some(PASSWORD_CHANGE_REQUIRED)
}

fn error_matches(container: Option<&serde_json::Value>) -> bool {
    container
        .and_then(|value| value.get(ENVELOPE_ERROR_FIELD))
        .and_then(serde_json::Value::as_str)
        == Some(ERROR_PASSWORD_CHANGE_REQUIRED)
}

/// UB 包络（已拆出 `code` 与 `data`）是否是强制改密拒绝。
pub fn envelope_requires_password_change(
    http_status: u16,
    business_code: Option<i64>,
    data: Option<&serde_json::Value>,
) -> bool {
    http_status == HTTP_FORBIDDEN
        && (business_code == Some(PASSWORD_CHANGE_REQUIRED) || error_matches(data))
}

/// 完整响应体（UB `{code,data}` 或 DAB `{detail}`）是否是强制改密拒绝。
pub fn body_requires_password_change(http_status: u16, body: &serde_json::Value) -> bool {
    if http_status != HTTP_FORBIDDEN {
        return false;
    }
    let ub = code_matches(body) || error_matches(body.get(ENVELOPE_UB_CONTAINER));
    let dab = body
        .get(ENVELOPE_DAB_CONTAINER)
        .is_some_and(|detail| code_matches(detail) || error_matches(Some(detail)));
    ub || dab
}

/// 原始响应文本版本；解析不出 JSON 时按「不是」处理。
pub fn raw_body_requires_password_change(http_status: u16, raw: &str) -> bool {
    http_status == HTTP_FORBIDDEN
        && serde_json::from_str::<serde_json::Value>(raw)
            .is_ok_and(|body| body_requires_password_change(http_status, &body))
}

/// 给失败消息加上 `error=PASSWORD_CHANGE_REQUIRED: ` 标记，便于日志检索与 Sidecar 透传。
pub fn tag_message(message: &str) -> String {
    format!("{ERROR_TAG_PREFIX}{ERROR_PASSWORD_CHANGE_REQUIRED}: {message}")
}

/// 消息是否带 [`tag_message`] 打的标记（经 `String` 错误链传递时据此找回统一 code）。
pub fn is_tagged(message: &str) -> bool {
    message.contains(&tag_message(""))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recognizes_ub_envelope_by_code_or_error() {
        let ub = json!({"code": 4223, "message": "password change required",
            "data": {"error": "PASSWORD_CHANGE_REQUIRED", "request_id": "r",
                     "details": {"allowed_ops": ["change_password"]}}});
        assert!(body_requires_password_change(403, &ub));
        assert!(body_requires_password_change(
            403,
            &json!({"data": {"error": "PASSWORD_CHANGE_REQUIRED"}})
        ));
        assert!(envelope_requires_password_change(403, Some(4223), None));
        assert!(envelope_requires_password_change(
            403,
            None,
            Some(&json!({"error": "PASSWORD_CHANGE_REQUIRED"}))
        ));
    }

    #[test]
    fn recognizes_dab_detail_envelope_with_and_without_error() {
        let code_only = json!({"detail": {"code": 4223, "message": "m", "retryable": false}});
        let full = json!({"detail": {"code": 4223, "error": "PASSWORD_CHANGE_REQUIRED",
            "dab_code": "ENTITLEMENT_UNAVAILABLE", "upstream_service": "userbackend",
            "upstream_http_status": 403}});
        assert!(body_requires_password_change(403, &code_only));
        assert!(body_requires_password_change(403, &full));
        assert!(raw_body_requires_password_change(403, &full.to_string()));
    }

    #[test]
    fn requires_http_403_and_ignores_dab_code_alone() {
        let ub = json!({"code": 4223, "data": {"error": "PASSWORD_CHANGE_REQUIRED"}});
        assert!(!body_requires_password_change(401, &ub));
        assert!(!body_requires_password_change(200, &ub));
        assert!(!envelope_requires_password_change(401, Some(4223), None));
        let entitlement = json!({"detail": {"dab_code": "ENTITLEMENT_UNAVAILABLE"}});
        assert!(!body_requires_password_change(403, &entitlement));
        assert!(!body_requires_password_change(
            403,
            &json!({"data": {"error": "password_change_required"}})
        ));
        assert!(!raw_body_requires_password_change(
            403,
            "<html>forbidden</html>"
        ));
    }

    #[test]
    fn tag_message_carries_the_error_marker() {
        assert_eq!(
            tag_message("blocked"),
            "error=PASSWORD_CHANGE_REQUIRED: blocked"
        );
        assert!(is_tagged(&format!("op.step: {}", tag_message("blocked"))));
        assert!(!is_tagged("op.step: PASSWORD_CHANGE_REQUIRED"));
        assert_eq!(HOST_ERROR_CODE, "CREDENTIAL_PASSWORD_CHANGE_REQUIRED");
    }
}
