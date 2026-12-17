//! 中转地址设置（relay-service.md §5.2 二维码 `r`、§6.1）：读、校验、落账本、重启控制连接。
//!
//! 用户 11-09 定：不再支持自定义中转。生效地址固定为内置默认；set 只剩「清掉升级前留下的覆盖值」，
//! 非空值一律拒收。升级前用过自定义中转的机器，已存凭据的地址与默认地址不同，走下面同一段退役逻辑。
//!
//! 换地址时旧 rv 只在旧中转上有效：[`super::relay_host::ensure_running`] 发现已存凭据的地址与新地址
//! 不同，会先在旧地址 `POST /v1/rv/revoke`（失败保留旧凭据按退避重试，超过 `RETIRE_MAX_ATTEMPTS`
//! 轮放弃并清旧凭据），再在新地址注册。内置默认地址随版本变化、没人调 set 时也走同一段逻辑。
//!
//! 只有中转地址设置命令（`relay_commands`，图形版）用得到，随命令门控；中转开关与生效地址的视图在
//! [`super::relay_switch`]（终端桥也用），起中转要的地址规范化在 [`super::relay::allowlist::normalize_relay_url`]。
use super::devices::CompanionFile;
#[cfg(test)]
use super::relay::constants::DEFAULT_RELAY_URL;
use super::relay_host;
pub use super::relay_switch::{view, MobileRelayUrl};
use super::service::{companion_path, SERVICE};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayUrlError {
    /// 收到非空地址：不再支持自定义中转。
    Fixed,
    Save,
}

/// 非空值一律拒收（[`RelayUrlError::Fixed`]）；`None` / 空串清掉升级前留下的覆盖值。
/// 返回生效地址是否变了（地址固定，实际恒为没变）。
pub fn apply(file: &mut CompanionFile, raw: Option<&str>) -> Result<bool, RelayUrlError> {
    if raw.map(str::trim).is_some_and(|value| !value.is_empty()) {
        return Err(RelayUrlError::Fixed);
    }
    let before = relay_host::relay_url(file);
    file.relay_url = None;
    Ok(relay_host::relay_url(file) != before)
}

/// 命令层入口：落账本；地址真的变了就停掉控制连接再按新地址起（作废旧 rv → 注册新 rv）。
pub(super) async fn set(raw: Option<&str>) -> Result<MobileRelayUrl, RelayUrlError> {
    let (file, changed) = {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        let changed = apply(&mut file, raw)?;
        file.save(&path).map_err(|_| RelayUrlError::Save)?;
        (file, changed)
    };
    if changed {
        tracing::info!(url = %relay_host::relay_url(&file), "mobile relay url changed");
        relay_host::stop();
        // 中转与局域网监听器同生同灭：监听器没开（没设备也没在出码）就等下次 ensure_listener。
        let listening = SERVICE.listener.lock().await.is_some();
        if listening && relay_host::allowed(&file) {
            relay_host::ensure_running().await;
        }
    }
    Ok(view(&file))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::relay::allowlist::normalize_relay_url;
    use crate::mobile::relay::constants::RELAY_URL_MAX_CHARS;

    #[test]
    fn only_plain_https_base_urls_are_accepted() {
        assert_eq!(
            normalize_relay_url(" https://relay.example.com/ ").as_deref(),
            Some("https://relay.example.com")
        );
        assert_eq!(
            normalize_relay_url("https://relay.example.com:8443//").as_deref(),
            Some("https://relay.example.com:8443")
        );
        for bad in [
            "http://relay.example.com",
            "http://127.0.0.1:9000",
            "wss://relay.example.com",
            "https://relay.example.com/v1",
            "https://relay.example.com?x=1",
            "https://relay.example.com#frag",
            "https://user:pw@relay.example.com",
            "relay.example.com",
            "",
        ] {
            assert!(normalize_relay_url(bad).is_none(), "{bad}");
        }
        let long = format!("https://{}.com", "a".repeat(RELAY_URL_MAX_CHARS));
        assert!(normalize_relay_url(&long).is_none());
    }

    /// 用户 11-09 定：不再支持自定义中转。非空值一律拒收，空串 / `None` 仍能清掉升级前的覆盖值。
    #[test]
    fn apply_rejects_custom_urls_and_still_clears_the_override() {
        const LEGACY: &str = "https://relay.example.com";
        let mut file = CompanionFile::default();
        assert!(view(&file).is_default);
        for raw in ["https://relay.example.com/", DEFAULT_RELAY_URL, "ftp://x"] {
            assert_eq!(
                apply(&mut file, Some(raw)),
                Err(RelayUrlError::Fixed),
                "{raw}"
            );
        }
        assert!(file.relay_url.is_none(), "rejected values are not stored");

        file.relay_url = Some(LEGACY.into());
        assert!(view(&file).is_default, "legacy override is ignored");
        assert_eq!(apply(&mut file, Some(LEGACY)), Err(RelayUrlError::Fixed));
        assert_eq!(
            file.relay_url.as_deref(),
            Some(LEGACY),
            "rejected set keeps the file"
        );
        assert_eq!(apply(&mut file, Some("  ")), Ok(false));
        assert!(file.relay_url.is_none(), "blank clears the override");
        file.relay_url = Some(LEGACY.into());
        assert_eq!(apply(&mut file, None), Ok(false));
        assert!(file.relay_url.is_none(), "None clears the override");
        assert_eq!(view(&file).url, DEFAULT_RELAY_URL);
    }

    /// 护栏：内置常量必须是合法的 https 基础地址，`relay_host::relay_url` 靠它规范化。
    #[test]
    fn default_relay_url_is_a_plain_https_base() {
        assert!(normalize_relay_url(DEFAULT_RELAY_URL).is_some());
    }

    #[test]
    fn relay_switch_defaults_on_and_follows_the_ledger() {
        let mut file = CompanionFile::default();
        assert!(view(&file).enabled, "relay defaults on");
        file.relay_disabled = true;
        assert!(!view(&file).enabled);
        let json = serde_json::to_value(view(&file)).unwrap();
        assert_eq!(json["enabled"], false);
    }
}
