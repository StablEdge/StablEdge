//! 连接器回执里的 provider 失败码 → 出站附件的静态失败码。
//!
//! # 为什么要按前缀认
//!
//! 飞书、钉钉的上传失败是一个固定码；微信不是——`wechat_api.unwrap` 会把服务端的 `ret` 或 HTTP
//! 状态拼在码尾（`..._UPLOAD_FAILED_-1`、`..._CDN_UPLOAD_500`）。只做精确匹配的话，微信的每一种
//! 失败都会落进兜底的"平台拒收"，看不出是上传被拒还是 token 失效，而这两者的处置完全不同：前者
//! 换个文件或稍后再试，后者必须回桌面端重新扫码。
use super::{
    SEND_FILE_AUTH_EXPIRED, SEND_FILE_BYTES_LOST, SEND_FILE_PROVIDER_REFUSED, SEND_FILE_TOO_LARGE,
    SEND_FILE_UPLOAD_REJECTED,
};

/// 连接器侧"分块没凑齐"的码，见 `connector_app/main.py` 的 `_send`。
const ATTACHMENT_MISSING: &str = "CHANNEL_ATTACHMENT_MISSING";
/// 固定形状的上传失败码。
const UPLOAD_FAILED_EXACT: &[&str] = &[
    "CHANNEL_PROVIDER_LARK_UPLOAD_FAILED",
    "CHANNEL_PROVIDER_DINGTALK_UPLOAD_FAILED",
    "CHANNEL_PROVIDER_DISCORD_UPLOAD_FAILED",
    "CHANNEL_PROVIDER_QQ_UPLOAD_FAILED",
    "CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED",
    // 通用名：新渠道（Slack 起）不再各起一个带渠道名的码。
    "CHANNEL_PROVIDER_UPLOAD_FAILED",
];
/// 码尾带服务端状态的上传失败码前缀（微信 `getuploadurl` 与 CDN 两段）。
const UPLOAD_FAILED_PREFIXES: &[&str] = &[
    "CHANNEL_PROVIDER_WECHAT_UPLOAD_FAILED",
    "CHANNEL_PROVIDER_WECHAT_CDN_UPLOAD",
];
/// bot token 失效，见 `connector_app/providers/wechat_api.py` 的 `StaleTokenError`。
const WECHAT_TOKEN_STALE: &str = "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE";
/// 通用的凭据被拒（Bot Token 失效 / 被重置），见 `connector_app/providers/discord_protocol.py`。
const PROVIDER_AUTH_FAILED: &str = "CHANNEL_PROVIDER_AUTH_FAILED";
/// AppID/AppSecret 换不到 access_token，见 `connector_app/providers/qq_api.py` 的 `QQAuthError`。
const QQ_AUTH: &str = "CHANNEL_PROVIDER_QQ_AUTH";
/// 连接器侧兜底的体积拒收（宿主已按 `QQ_MAX_MEDIA_BYTES` 先拦，这里只防两端常量漂移）。
const QQ_MEDIA_TOO_LARGE: &str = "CHANNEL_PROVIDER_QQ_MEDIA_TOO_LARGE";

/// 收敛成静态串是为了让调用方能穷举分支；`None`（连接器没给码）也必须有个落点，否则失败会长
/// 得像成功。
pub(super) fn provider_failure(error_code: Option<&str>) -> &'static str {
    let Some(code) = error_code else {
        return SEND_FILE_PROVIDER_REFUSED;
    };
    if code == ATTACHMENT_MISSING {
        return SEND_FILE_BYTES_LOST;
    }
    if code == WECHAT_TOKEN_STALE || code == PROVIDER_AUTH_FAILED || code == QQ_AUTH {
        return SEND_FILE_AUTH_EXPIRED;
    }
    if code == QQ_MEDIA_TOO_LARGE {
        return SEND_FILE_TOO_LARGE;
    }
    if UPLOAD_FAILED_EXACT.contains(&code)
        || UPLOAD_FAILED_PREFIXES
            .iter()
            .any(|prefix| code.starts_with(prefix))
    {
        return SEND_FILE_UPLOAD_REJECTED;
    }
    SEND_FILE_PROVIDER_REFUSED
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_ack_never_maps_to_a_success() {
        // 缺权限与"字节没跟上"要分开：前者用户去开放平台补权限，后者是本机侧的问题。
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_LARK_UPLOAD_FAILED")),
            SEND_FILE_UPLOAD_REJECTED
        );
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED")),
            SEND_FILE_UPLOAD_REJECTED
        );
        assert_eq!(
            provider_failure(Some("CHANNEL_ATTACHMENT_MISSING")),
            SEND_FILE_BYTES_LOST
        );
        // 连接器没给码也必须落到某个失败上，不能因为"没说原因"就当成发出去了。
        assert_eq!(provider_failure(None), SEND_FILE_PROVIDER_REFUSED);
    }

    #[test]
    fn wechat_upload_failures_are_recognised_despite_their_status_suffix() {
        for code in [
            "CHANNEL_PROVIDER_WECHAT_UPLOAD_FAILED_-1",
            "CHANNEL_PROVIDER_WECHAT_UPLOAD_FAILED_HTTP_502",
            "CHANNEL_PROVIDER_WECHAT_CDN_UPLOAD_500",
            "CHANNEL_PROVIDER_WECHAT_CDN_UPLOAD_NO_PARAM",
        ] {
            assert_eq!(
                provider_failure(Some(code)),
                SEND_FILE_UPLOAD_REJECTED,
                "{code}"
            );
        }
    }

    #[test]
    fn a_stale_wechat_token_is_told_apart_from_a_refusal() {
        // 重试或换文件都没用，只有重新扫码能好；混进"平台拒收"会让人白试好几轮。
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_WECHAT_TOKEN_STALE")),
            SEND_FILE_AUTH_EXPIRED
        );
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_AUTH_FAILED")),
            SEND_FILE_AUTH_EXPIRED
        );
    }

    #[test]
    fn discord_upload_failures_are_upload_rejections() {
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_DISCORD_UPLOAD_FAILED")),
            SEND_FILE_UPLOAD_REJECTED
        );
    }

    #[test]
    fn qq_failures_land_on_their_own_remedies() {
        // 凭据失效要回设置页重填 AppSecret，超限要换小文件，上传被拒才是平台问题。
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_QQ_AUTH")),
            SEND_FILE_AUTH_EXPIRED
        );
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_QQ_MEDIA_TOO_LARGE")),
            SEND_FILE_TOO_LARGE
        );
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_QQ_UPLOAD_FAILED")),
            SEND_FILE_UPLOAD_REJECTED
        );
    }

    #[test]
    fn generic_provider_codes_map_like_their_named_siblings() {
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_UPLOAD_FAILED")),
            SEND_FILE_UPLOAD_REJECTED
        );
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_AUTH_FAILED")),
            SEND_FILE_AUTH_EXPIRED
        );
    }

    #[test]
    fn a_wechat_send_error_after_a_good_upload_is_a_refusal() {
        // 字节已经上了 CDN，是那条消息被拒（会话不可达等），不是上传的问题。
        assert_eq!(
            provider_failure(Some("CHANNEL_PROVIDER_WECHAT_ERROR_-2")),
            SEND_FILE_PROVIDER_REFUSED
        );
    }
}
