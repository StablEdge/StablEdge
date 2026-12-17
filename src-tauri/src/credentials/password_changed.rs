//! 「他处改密导致本机会话失效」的宿主侧契约（内测问题 0077）。
//!
//! userbackend 在用户改密 / 管理员重置密码后撤销该账号的其他会话，三处信号同源：
//! - `op=refresh` 返回业务码 `4221`，`data.error = "PASSWORD_CHANGED"`；
//! - 被撤销的 access token 访问时返回 401，`data.error = "PASSWORD_CHANGED"`；
//! - 同步长连接收到 `bye{reason:"token_revoked", revoke_reason:"password_changed"}`。
//!
//! 三者在宿主侧统一折叠为 `LeaseError::SessionInvalid`，失败详情里带
//! `error=PASSWORD_CHANGED` 标记；前端与 Sidecar 只认这个标记来选择
//! 「密码已修改，请重新登录」提示，退出流程与 4219/4220 完全相同。

/// 包络 `data.error` 的取值。与前端 `PASSWORD_CHANGED_ERROR`、Sidecar
/// `ERROR_PASSWORD_CHANGED` 同源，改动需同步三处。
pub const ERROR_PASSWORD_CHANGED: &str = "PASSWORD_CHANGED";

/// 同步长连接 `bye.revoke_reason` 与宿主事件 `auth_session_invalidated.reason` 的取值。
#[cfg_attr(feature = "me", allow(dead_code))] // 统一同步专用，Me 不编 `sync/`
pub const REVOKE_REASON_PASSWORD_CHANGED: &str = "password_changed";

/// 包络里携带失败原因的字段名（`data.error`）。
const ENVELOPE_ERROR_FIELD: &str = "error";

/// 失败详情里的原因标记前缀；前端 / Sidecar 的匹配正则以它为锚点。
const ERROR_TAG_PREFIX: &str = "error=";

/// 本地标记失效时合成的 HTTP 状态（服务端对同一情形返回 401）。
const SYNTHETIC_HTTP_STATUS: u16 = 401;

/// 本地标记失效时的说明文本（只进日志与错误详情，不直接展示给用户）。
const INVALIDATED_MESSAGE: &str = "password changed, please log in again";

/// 包络 `data.error` 是否为 `PASSWORD_CHANGED`（精确匹配）。
pub fn envelope_reports_password_changed(data: Option<&serde_json::Value>) -> bool {
    data.and_then(|value| value.get(ENVELOPE_ERROR_FIELD))
        .and_then(serde_json::Value::as_str)
        == Some(ERROR_PASSWORD_CHANGED)
}

/// 包络带 `PASSWORD_CHANGED` 时给失败消息加上 `error=PASSWORD_CHANGED: ` 标记，
/// 其余情况原样返回。标记随 `classify_op_error` 进入 `SessionInvalid` 详情。
pub fn tag_message(data: Option<&serde_json::Value>, message: String) -> String {
    if envelope_reports_password_changed(data) {
        format!("{ERROR_TAG_PREFIX}{ERROR_PASSWORD_CHANGED}: {message}")
    } else {
        message
    }
}

/// broker 被同步长连接标记失效后，后续租约返回的 `SessionInvalid` 详情。
///
/// 形状与 `classify_op_error` 的 `code=… status=…: …` 对齐，便于日志检索。
pub fn invalidated_detail() -> String {
    format!(
        "code={SYNTHETIC_HTTP_STATUS} status={SYNTHETIC_HTTP_STATUS}: \
         {ERROR_TAG_PREFIX}{ERROR_PASSWORD_CHANGED}: {INVALIDATED_MESSAGE}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_only_exact_password_changed_envelopes() {
        let hit = serde_json::json!({ "error": "PASSWORD_CHANGED" });
        let miss = serde_json::json!({ "error": "password_changed" });
        assert_eq!(
            tag_message(Some(&hit), "token revoked".into()),
            "error=PASSWORD_CHANGED: token revoked"
        );
        assert_eq!(tag_message(Some(&miss), "x".into()), "x");
        assert_eq!(tag_message(None, "x".into()), "x");
        assert_eq!(
            tag_message(Some(&serde_json::json!({ "error": 1 })), "x".into()),
            "x"
        );
    }

    #[test]
    fn refresh_code_4221_is_a_dead_refresh() {
        let error = super::super::userbackend::OpError {
            business_code: super::super::userbackend::code::REFRESH_PASSWORD_CHANGED,
            http_status: 401,
            message: tag_message(
                Some(&serde_json::json!({ "error": "PASSWORD_CHANGED" })),
                "m".into(),
            ),
        };
        assert!(error.is_refresh_rejected());
        assert_eq!(error.message, "error=PASSWORD_CHANGED: m");
    }

    #[test]
    fn invalidated_detail_carries_the_password_changed_tag() {
        let detail = invalidated_detail();
        assert!(detail.starts_with("code=401 status=401: "));
        assert!(detail.contains("error=PASSWORD_CHANGED"));
    }
}
