//! 凭据写进 keyring 之前的形状校验。
//!
//! 大多数渠道的凭据是一串不透明的 token，宿主无从校验；但有的渠道要两枚令牌、且前缀固定
//! （Slack 的 app-level `xapp-` 与 bot `xoxb-`）。填反或漏填在这里就拦下：否则要等连接器起来
//! 连一次平台才报错，用户看到的是"连接失败"而不是"第二个框填错了"。
//!
//! 校验失败只回静态原因，**绝不**把凭据片段带进错误或日志。
use super::commands::CHANNEL_SECRET_INVALID;
use super::config::ConnectorProvider;
use crate::commands::error::{CommandResult, SerializableError};
use serde::Deserialize;

/// Slack Socket Mode 的 app-level token 前缀（`connections:write`）。
const SLACK_APP_TOKEN_PREFIX: &str = "xapp-";
/// Slack bot token 前缀。
const SLACK_BOT_TOKEN_PREFIX: &str = "xoxb-";

pub(super) const SECRET_NOT_JSON: &str = "Channel credential must be a JSON object";
pub(super) const SECRET_APP_TOKEN: &str = "App-level token must start with xapp-";
pub(super) const SECRET_BOT_TOKEN: &str = "Bot token must start with xoxb-";

/// 双令牌凭据的 JSON 形状；与 `connector_app/providers/slack.py` 的读取口径一致。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DualTokenSecret {
    app_token: String,
    bot_token: String,
}

/// 命令入口用：空串原样放行（那是“清除凭据”），否则形状不对就报 `CHANNEL_SECRET_INVALID`。
pub(super) fn checked(provider: ConnectorProvider, secret: &str) -> CommandResult<&str> {
    if secret.is_empty() {
        return Ok(secret);
    }
    validate(provider, secret)
        .map(|()| secret)
        .map_err(|reason| SerializableError::new(CHANNEL_SECRET_INVALID, reason))
}

/// 凭据形状合法返回 `Ok`；`Err` 是可直接展示给用户的静态原因。
pub(super) fn validate(provider: ConnectorProvider, secret: &str) -> Result<(), &'static str> {
    match provider {
        ConnectorProvider::Slack => validate_dual_token(secret),
        _ => Ok(()),
    }
}

fn validate_dual_token(secret: &str) -> Result<(), &'static str> {
    let parsed: DualTokenSecret = serde_json::from_str(secret).map_err(|_| SECRET_NOT_JSON)?;
    if !parsed.app_token.trim().starts_with(SLACK_APP_TOKEN_PREFIX) {
        return Err(SECRET_APP_TOKEN);
    }
    if !parsed.bot_token.trim().starts_with(SLACK_BOT_TOKEN_PREFIX) {
        return Err(SECRET_BOT_TOKEN);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opaque_token_channels_are_not_second_guessed() {
        assert_eq!(validate(ConnectorProvider::Telegram, "123:abc"), Ok(()));
        assert_eq!(validate(ConnectorProvider::Lark, "{}"), Ok(()));
    }

    #[test]
    fn dual_token_secret_accepts_the_right_prefixes() {
        let secret = r#"{"app_token":"xapp-1-A","bot_token":"xoxb-1-B"}"#;
        assert_eq!(validate(ConnectorProvider::Slack, secret), Ok(()));
    }

    #[test]
    fn swapped_or_missing_tokens_are_rejected_without_echoing_them() {
        let swapped = r#"{"app_token":"xoxb-1-B","bot_token":"xapp-1-A"}"#;
        assert_eq!(
            validate(ConnectorProvider::Slack, swapped),
            Err(SECRET_APP_TOKEN)
        );
        let bad_bot = r#"{"app_token":"xapp-1-A","bot_token":"xoxp-user"}"#;
        assert_eq!(
            validate(ConnectorProvider::Slack, bad_bot),
            Err(SECRET_BOT_TOKEN)
        );
        assert_eq!(
            validate(ConnectorProvider::Slack, "xoxb-plain"),
            Err(SECRET_NOT_JSON)
        );
        let missing = r#"{"app_token":"xapp-1-A"}"#;
        assert_eq!(
            validate(ConnectorProvider::Slack, missing),
            Err(SECRET_NOT_JSON)
        );
        assert!(checked(ConnectorProvider::Slack, swapped).is_err());
        assert_eq!(checked(ConnectorProvider::Slack, "").ok(), Some(""));
        for reason in [SECRET_NOT_JSON, SECRET_APP_TOKEN, SECRET_BOT_TOKEN] {
            assert!(!reason.contains("xapp-1") && !reason.contains("xoxb-1"));
        }
    }

    const FAKE_SECRET: &str = "sk-fake-feishu-secret-123";

    #[test]
    fn rejected_secret_never_appears_in_error_code_message_or_debug() {
        let plain = FAKE_SECRET.to_owned();
        let in_app_slot = format!(r#"{{"app_token":"{FAKE_SECRET}","bot_token":"xoxb-1-B"}}"#);
        let in_bot_slot = format!(r#"{{"app_token":"xapp-1-A","bot_token":"{FAKE_SECRET}"}}"#);
        for secret in [plain, in_app_slot, in_bot_slot] {
            let error = checked(ConnectorProvider::Slack, &secret).unwrap_err();
            assert_eq!(error.code, CHANNEL_SECRET_INVALID);
            for rendered in [
                format!("{error:?}"),
                error.to_string(),
                error.message.clone(),
            ] {
                assert!(!rendered.contains(FAKE_SECRET), "凭据被回显：{rendered}");
            }
        }
    }

    #[test]
    fn lark_secret_passes_through_without_being_rewritten() {
        assert_eq!(
            checked(ConnectorProvider::Lark, FAKE_SECRET).ok(),
            Some(FAKE_SECRET)
        );
    }
}
