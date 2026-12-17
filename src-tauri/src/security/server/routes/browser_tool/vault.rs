//! `login` / `fill_generated_password` 用到的保管箱主密钥读取、旧密钥回收登记与
//! 登录响应拼装（从 `browser_tool.rs` 移出；Q-80 加选号状态 `needs_account_choice`）。

use super::types::BrowserToolLoginRequest;
use crate::agent_browser::service::LoginOutcome;
use crate::ipc::constants::browser_login_status as status;
use crate::security::error::SecurityError;
use crate::security::keyring::ScopedVaultKey;
use crate::security::server::SecurityState;
use serde::Serialize;

/// `login` 的响应。密码 / 保管箱条目 id 一律不出现在这里。
#[derive(Serialize)]
pub(crate) struct BrowserToolLoginResponse {
    /// 取值见 [`status`]（`ipc/constants/browser_login_status.rs`）。
    pub(super) status: &'static str,
    pub(super) message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) verified: Option<bool>,
    /// 仅 `needs_account_choice`：去重后的候选用户名，顺序同保管箱排序。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) candidates: Option<Vec<String>>,
}

impl BrowserToolLoginResponse {
    fn new(status: &'static str, message: String) -> Self {
        Self {
            status,
            message,
            username: None,
            verified: None,
            candidates: None,
        }
    }
}

pub(super) fn vault_key(state: &SecurityState) -> Result<ScopedVaultKey, SecurityError> {
    let scope = state.account_scope.snapshot();
    state
        .keyring
        .get_or_create_scoped_browser_vault_key(&scope)
        .map_err(|e| SecurityError::Keyring(format!("读取保管箱主密钥失败: {e}")))
}

pub(super) fn mark_legacy_vault_pending(state: &SecurityState) -> Result<(), SecurityError> {
    let scope = state.account_scope.snapshot();
    let registry = crate::security::credential_registry::CredentialRegistry::for_scope(&scope)?;
    let locator = crate::security::credential_registry::CredentialLocator::for_scope(
        &scope,
        crate::security::credential_registry::CredentialKind::BrowserVault,
        "default",
        "master",
    )?;
    registry.mark_delete_pending(
        &locator,
        crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY,
        crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
    )
}

/// 请求里的 `username`（可缺省）只用于 `needs_credentials` 的说明。
pub(super) fn login_response(
    outcome: LoginOutcome,
    req: &BrowserToolLoginRequest,
) -> BrowserToolLoginResponse {
    let domain = req.domain.as_str();
    let requested = req.username.as_deref().map(str::trim);
    match outcome {
        LoginOutcome::NeedsCredentials => {
            let message = match requested.filter(|name| !name.is_empty()) {
                Some(name) => format!("保管箱中没有 {domain} 的 agent 账号 {name}"),
                None => format!("保管箱中没有 {domain} 的 agent 账号"),
            };
            BrowserToolLoginResponse::new(status::NEEDS_CREDENTIALS, message)
        }
        LoginOutcome::NeedsAccountChoice { candidates } => {
            let message = format!(
                "保管箱中有 {domain} 的 {} 个 agent 账号（{}），未填写表单；请带 username 指定其中一个再调用 login",
                candidates.len(),
                candidates.join("、")
            );
            BrowserToolLoginResponse {
                candidates: Some(candidates),
                ..BrowserToolLoginResponse::new(status::NEEDS_ACCOUNT_CHOICE, message)
            }
        }
        LoginOutcome::Filled { username } => BrowserToolLoginResponse {
            username: Some(username.clone()),
            ..BrowserToolLoginResponse::new(
                status::FILLED,
                format!("已用账号 {username} 填写 {domain} 的登录表单（未提交）"),
            )
        },
        LoginOutcome::Submitted { username, verified } => {
            let message = if verified {
                format!("已用账号 {username} 登录 {domain}，页面已离开登录表单")
            } else {
                format!(
                    "已用账号 {username} 提交 {domain} 的登录表单；页面仍有密码框，请用 text/screenshot 确认是否需要验证码或密码有误"
                )
            };
            BrowserToolLoginResponse {
                username: Some(username),
                verified: Some(verified),
                ..BrowserToolLoginResponse::new(status::SUBMITTED, message)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(outcome: LoginOutcome, requested: Option<&str>) -> serde_json::Value {
        let req: BrowserToolLoginRequest = serde_json::from_value(serde_json::json!({
            "thread_id": "t1",
            "domain": "example.com",
            "username": requested,
        }))
        .unwrap();
        serde_json::to_value(login_response(outcome, &req)).unwrap()
    }

    #[test]
    fn needs_credentials_names_the_requested_username() {
        let plain = json(LoginOutcome::NeedsCredentials, None);
        assert_eq!(plain["status"], status::NEEDS_CREDENTIALS);
        assert_eq!(plain["message"], "保管箱中没有 example.com 的 agent 账号");
        let named = json(LoginOutcome::NeedsCredentials, Some(" alice "));
        assert_eq!(
            named["message"],
            "保管箱中没有 example.com 的 agent 账号 alice"
        );
        assert!(named.get("candidates").is_none());
    }

    #[test]
    fn account_choice_lists_only_usernames() {
        let outcome = LoginOutcome::NeedsAccountChoice {
            candidates: vec!["bob".into(), "alice".into()],
        };
        let value = json(outcome, None);
        assert_eq!(value["status"], status::NEEDS_ACCOUNT_CHOICE);
        assert_eq!(value["candidates"], serde_json::json!(["bob", "alice"]));
        let keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys.len(),
            3,
            "only status / message / candidates: {keys:?}"
        );
        assert!(value["message"].as_str().unwrap().contains("bob、alice"));
    }

    #[test]
    fn filled_and_submitted_keep_their_fields() {
        let filled = json(
            LoginOutcome::Filled {
                username: "bot".into(),
            },
            None,
        );
        assert_eq!(filled["status"], status::FILLED);
        assert_eq!(filled["username"], "bot");
        assert!(filled.get("verified").is_none() && filled.get("candidates").is_none());
        let submitted = json(
            LoginOutcome::Submitted {
                username: "bot".into(),
                verified: true,
            },
            None,
        );
        assert_eq!(submitted["status"], status::SUBMITTED);
        assert_eq!(submitted["verified"], true);
    }
}
