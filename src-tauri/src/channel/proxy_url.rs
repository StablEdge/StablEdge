//! 渠道账号的可选出站代理地址：保存时校验，原样透传给连接器。
//!
//! 为空表示跟随系统代理（连接器子进程继承 `HTTP(S)_PROXY` / `ALL_PROXY`，见
//! [`super::spawn`]）。显式地址优先于系统代理。
//!
//! URL 里带用户名密码一律拒绝：配置文件是明文，start 帧也会把它带进连接器进程，凭据
//! 只能进钥匙串。SOCKS 后端是否装好只有连接器自己知道，那一侧缺依赖时同样报
//! [`CHANNEL_PROXY_URL_INVALID`]（见 `connector_app/net_proxy.py`）。

use super::config::CHANNEL_CONFIG_INVALID;
use crate::commands::error::SerializableError;

pub const CHANNEL_PROXY_URL_INVALID: &str = "CHANNEL_PROXY_URL_INVALID";
pub const PROXY_URL_REJECTED: &str = "invalid connector proxy url";
const MAX_PROXY_URL_CHARS: usize = 512;
const ALLOWED_SCHEMES: [&str; 3] = ["http", "https", "socks5"];

/// 校验一个代理地址；`None` 与空白串都算"跟随系统"，视为合法。
pub fn validate(raw: Option<&str>) -> Result<(), &'static str> {
    let Some(value) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    if value.len() > MAX_PROXY_URL_CHARS {
        return Err(PROXY_URL_REJECTED);
    }
    let parsed = url::Url::parse(value).map_err(|_| PROXY_URL_REJECTED)?;
    let scheme_ok = ALLOWED_SCHEMES.contains(&parsed.scheme());
    let has_host = parsed.host_str().is_some_and(|host| !host.is_empty());
    let has_credentials = !parsed.username().is_empty() || parsed.password().is_some();
    if !scheme_ok || !has_host || has_credentials {
        return Err(PROXY_URL_REJECTED);
    }
    Ok(())
}

/// 去掉首尾空白；空串折叠成 `None`（跟随系统），配置里不留"有字段但没值"的第三种状态。
pub fn normalized(raw: Option<String>) -> Option<String> {
    raw.map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

/// 校验失败的原因是否出自代理地址；保存路径据此返回专门的错误码而不是笼统的配置无效。
pub fn is_proxy_rejection(reason: &str) -> bool {
    reason == PROXY_URL_REJECTED
}

/// [`super::config::ChannelConfig::validate`] 失败时给前端的错误：代理地址单独一个码，
/// 设置页才能把提示落到代理输入框上，其余仍是 `CHANNEL_CONFIG_INVALID`。
pub fn config_rejection(reason: &'static str) -> SerializableError {
    let code = if is_proxy_rejection(reason) {
        CHANNEL_PROXY_URL_INVALID
    } else {
        CHANNEL_CONFIG_INVALID
    };
    SerializableError::new(code, reason)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_means_follow_the_system() {
        assert_eq!(validate(None), Ok(()));
        assert_eq!(validate(Some("")), Ok(()));
        assert_eq!(validate(Some("   ")), Ok(()));
    }

    #[test]
    fn allowed_schemes_pass() {
        for ok in [
            "http://127.0.0.1:7890",
            "https://proxy.example.com:8443",
            "socks5://127.0.0.1:1080",
            "http://[::1]:7890",
        ] {
            assert_eq!(validate(Some(ok)), Ok(()), "{ok}");
        }
    }

    #[test]
    fn credentials_unknown_schemes_and_garbage_are_rejected() {
        for bad in [
            "http://user:pass@127.0.0.1:7890",
            "socks5://user@127.0.0.1:1080",
            "ftp://127.0.0.1:21",
            "socks4://127.0.0.1:1080",
            "127.0.0.1:7890",
            "not a url",
            "http://",
        ] {
            assert_eq!(validate(Some(bad)), Err(PROXY_URL_REJECTED), "{bad}");
        }
        let long = format!("http://{}.example.com", "a".repeat(MAX_PROXY_URL_CHARS));
        assert_eq!(validate(Some(&long)), Err(PROXY_URL_REJECTED));
    }

    #[test]
    fn blank_proxy_collapses_to_none() {
        assert_eq!(normalized(Some("  ".to_owned())), None);
        assert_eq!(normalized(None), None);
        assert_eq!(
            normalized(Some(" http://127.0.0.1:7890 ".to_owned())).as_deref(),
            Some("http://127.0.0.1:7890")
        );
    }

    #[test]
    fn rejection_reason_is_recognisable() {
        assert!(is_proxy_rejection(PROXY_URL_REJECTED));
        assert!(!is_proxy_rejection("invalid connector model"));
        assert_eq!(
            config_rejection(PROXY_URL_REJECTED).code,
            CHANNEL_PROXY_URL_INVALID
        );
        assert_eq!(
            config_rejection("invalid connector model").code,
            CHANNEL_CONFIG_INVALID
        );
    }
}
