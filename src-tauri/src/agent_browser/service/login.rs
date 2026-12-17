//! agent 自有账号：`login`（用保管箱 owner=agent 的账号填登录表单，选号见 [`pick`]）与
//! `fill_generated_password`（注册流程：Host 生成强密码填入并入库）。
//!
//! 边界：
//! - 密码明文只在 Rust 内存与目标页面存在，**不进工具返回值**；登记到本 thread 的
//!   脱敏集合，之后 `get_text` / `execute_js` 命中即替换为 `***`。
//! - 凭据录入不经过模型：无账号时返回 [`LoginOutcome::NeedsCredentials`]，由 agent
//!   经 `ask_user(input_kind="credential")` 让用户在前端直写保管箱。

use super::{backend_of, resolve_target, sync_cookies_back, SharedState};
use crate::agent_browser::AgentBrowserError;
use crate::commands::browser_credential::autofill_script::{
    autofill_script, fill_by_selectors_script, password_field_present_script,
};
use crate::commands::browser_credential::store::{generate_strong_password, Vault, OWNER_AGENT};
use crate::security::keyring::ScopedVaultKey;
use std::path::PathBuf;
use std::time::Duration;

mod pick;
use pick::LoginAccount;

/// 提交后等待页面响应、再探测密码框是否消失的时长。
const POST_SUBMIT_SETTLE: Duration = Duration::from_millis(2000);

/// `login` 的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoginOutcome {
    /// 保管箱里没有该域名（或指定用户名）的 agent 账号。
    NeedsCredentials,
    /// 同站点有多个 agent 账号且未指定用户名：去重后的候选用户名（不含密码 / id），未填表。
    NeedsAccountChoice { candidates: Vec<String> },
    /// 已填表未提交（`submit=false`）。
    Filled { username: String },
    /// 已填表并提交；`verified` 表示提交后密码框已消失（视为登录成功并已标记）。
    Submitted { username: String, verified: bool },
}

/// `fill_generated_password` 的结果（不含密码）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FillOutcome {
    pub username: String,
    pub filled_fields: u32,
}

fn normalize_domain(domain: &str) -> Result<String, AgentBrowserError> {
    let d = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    if d.is_empty() || d.contains('/') || d.contains(char::is_whitespace) {
        return Err(AgentBrowserError::Validation(format!(
            "domain 不合法: `{domain}`（应为形如 example.com 的主机名）"
        )));
    }
    Ok(d)
}

async fn user_root_of(state: &SharedState) -> Result<PathBuf, AgentBrowserError> {
    state
        .read()
        .await
        .user_root()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| AgentBrowserError::Internal("agent browser user root not bound".into()))
}

fn store_err(e: crate::commands::browser_credential::store::StoreError) -> AgentBrowserError {
    AgentBrowserError::Internal(e.to_string())
}

fn eval_bool(raw: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

fn eval_u64(raw: &str) -> u64 {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
}

/// 用保管箱里 `(domain, owner=agent)` 的账号（可按 `username` 指定）填当前页面的登录表单。
pub async fn login(
    state: &SharedState,
    vault: ScopedVaultKey,
    thread_id: &str,
    tab_id: Option<&str>,
    account: LoginAccount<'_>,
    submit: bool,
) -> Result<LoginOutcome, AgentBrowserError> {
    let (vault_key_id, vault_key, legacy_vault_key) = vault;
    let domain = normalize_domain(account.domain)?;
    let tab = resolve_target(state, thread_id, tab_id).await?;
    let root = user_root_of(state).await?;

    let key = (vault_key_id.clone(), vault_key, legacy_vault_key);
    let secret = match pick::pick_secret(root, key, &domain, account.username).await? {
        Ok(secret) => secret,
        Err(outcome) => return Ok(outcome),
    };

    state
        .write()
        .await
        .add_redaction(thread_id, &secret.password);
    let backend = backend_of(state).await;
    let filled = backend
        .evaluate(
            thread_id,
            &tab,
            autofill_script(&secret.username, &secret.password),
        )
        .await?;
    if !eval_bool(&filled) {
        return Err(AgentBrowserError::Validation(
            "当前页面没有可见的密码输入框，请先导航到登录页".to_string(),
        ));
    }
    if !submit {
        return Ok(LoginOutcome::Filled {
            username: secret.username,
        });
    }

    backend.press_key(thread_id, &tab, "Enter").await?;
    tokio::time::sleep(POST_SUBMIT_SETTLE).await;
    let still_present = backend
        .evaluate(thread_id, &tab, password_field_present_script())
        .await
        .map(|raw| eval_bool(&raw))
        .unwrap_or(true);
    let verified = !still_present;
    if verified {
        let root = user_root_of(state).await?;
        let id = secret.id.clone();
        let key_id = vault_key_id.clone();
        let _ = tokio::task::spawn_blocking(move || {
            Vault::open_with_rekey(&root, &key_id, &vault_key, legacy_vault_key.as_ref())
                .and_then(|v| v.set_verified(&id, true))
        })
        .await;
        // 登录成功后把新 Cookie 回写给用户（共享开时）。
        sync_cookies_back(state, thread_id).await;
    }
    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        domain = %domain,
        verified,
        "agent login submitted (credentials not logged)"
    );
    Ok(LoginOutcome::Submitted {
        username: secret.username,
        verified,
    })
}

/// `fill_generated_password` 的表单描述。
#[derive(Debug, Clone, Copy)]
pub struct GeneratedPasswordForm<'a> {
    pub domain: &'a str,
    pub username: &'a str,
    pub password_selector: &'a str,
    pub confirm_selector: Option<&'a str>,
}

/// 注册流程：生成强随机密码填入 `password_selector`（与可选 `confirm_selector`），
/// 以 `verified=false` 写入保管箱（owner=agent）。密码不返回给调用方。
pub async fn fill_generated_password(
    state: &SharedState,
    vault_key_id: String,
    vault_key: [u8; 32],
    legacy_vault_key: Option<[u8; 32]>,
    thread_id: &str,
    tab_id: Option<&str>,
    form: GeneratedPasswordForm<'_>,
) -> Result<FillOutcome, AgentBrowserError> {
    let GeneratedPasswordForm {
        domain,
        username,
        password_selector,
        confirm_selector,
    } = form;
    let domain = normalize_domain(domain)?;
    let username = username.trim();
    if username.is_empty() {
        return Err(AgentBrowserError::Validation("username 不能为空".into()));
    }
    if password_selector.trim().is_empty() {
        return Err(AgentBrowserError::Validation(
            "password_selector 不能为空".into(),
        ));
    }
    let tab = resolve_target(state, thread_id, tab_id).await?;
    let root = user_root_of(state).await?;

    let password = generate_strong_password();
    state.write().await.add_redaction(thread_id, &password);

    let mut pairs: Vec<(&str, &str)> = vec![(password_selector, password.as_str())];
    if let Some(confirm) = confirm_selector.map(str::trim).filter(|s| !s.is_empty()) {
        pairs.push((confirm, password.as_str()));
    }
    let expected = pairs.len() as u64;
    let raw = backend_of(state)
        .await
        .evaluate(thread_id, &tab, fill_by_selectors_script(&pairs))
        .await?;
    let filled = eval_u64(&raw);
    if filled < expected {
        return Err(AgentBrowserError::Validation(format!(
            "只找到 {filled}/{expected} 个密码输入框，请检查选择器"
        )));
    }

    let (d, u, p) = (domain.clone(), username.to_string(), password.clone());
    tokio::task::spawn_blocking(move || {
        let vault =
            Vault::open_with_rekey(&root, &vault_key_id, &vault_key, legacy_vault_key.as_ref())?;
        vault.upsert(None, &d, &u, &p, OWNER_AGENT, false)
    })
    .await
    .map_err(|e| AgentBrowserError::Internal(e.to_string()))?
    .map_err(store_err)?;

    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        domain = %domain,
        "generated password filled and stored (unverified)"
    );
    Ok(FillOutcome {
        username: username.to_string(),
        filled_fields: filled as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_browser::backend::mock::MockBackend;
    use crate::agent_browser::AgentBrowserState;
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn key() -> [u8; 32] {
        [7u8; 32]
    }

    fn vault(root: &std::path::Path) -> Vault {
        Vault::open_with_rekey(root, "test", &key(), None).unwrap()
    }

    fn state_with_root(root: &std::path::Path) -> (SharedState, Arc<MockBackend>) {
        let mock = Arc::new(MockBackend::default());
        let state: SharedState = Arc::new(RwLock::new(
            AgentBrowserState::with_backend(mock.clone()).with_user_root(root.to_path_buf()),
        ));
        (state, mock)
    }

    #[test]
    fn normalizes_domain() {
        assert_eq!(normalize_domain(" .Example.COM ").unwrap(), "example.com");
        assert!(normalize_domain("https://x").is_err());
        assert!(normalize_domain("").is_err());
    }

    #[tokio::test]
    async fn login_without_agent_account_asks_for_credentials() {
        let tmp = tempfile::tempdir().unwrap();
        let (state, _mock) = state_with_root(tmp.path());
        super::super::open(&state, "t1", "https://example.com/login", false, false)
            .await
            .unwrap();
        let outcome = login(
            &state,
            ("test".into(), key(), None),
            "t1",
            None,
            "example.com".into(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(outcome, LoginOutcome::NeedsCredentials);
    }

    #[tokio::test]
    async fn login_fills_submits_and_redacts_password() {
        let tmp = tempfile::tempdir().unwrap();
        let seeded_vault = vault(tmp.path());
        let rec = seeded_vault
            .upsert(None, "example.com", "bot", "S3cret!pw", OWNER_AGENT, false)
            .unwrap();
        let (state, mock) = state_with_root(tmp.path());
        super::super::open(&state, "t1", "https://example.com/login", false, false)
            .await
            .unwrap();
        // autofill 返回 true；提交后探测密码框返回 false（已消失）。
        *mock.eval_result.lock().unwrap() = Some("true".into());
        // 注意 mock 对每次 evaluate 返回同一预设；这里用 "true" → 填表成功但
        // 「密码框仍在」→ verified=false。
        let outcome = login(
            &state,
            ("test".into(), key(), None),
            "t1",
            None,
            "example.com".into(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(
            outcome,
            LoginOutcome::Submitted {
                username: "bot".into(),
                verified: false
            }
        );
        assert!(mock
            .calls()
            .iter()
            .any(|c| c.starts_with("press_key:t1:") && c.ends_with(":Enter")));
        // 密码进入脱敏集合。
        assert_eq!(
            state.read().await.redact("t1", "x S3cret!pw y".into()),
            "x *** y"
        );
        assert!(!vault(tmp.path()).list(OWNER_AGENT).unwrap()[0].verified);
        let _ = rec;
    }

    #[tokio::test]
    async fn login_verifies_when_password_field_disappears() {
        let tmp = tempfile::tempdir().unwrap();
        vault(tmp.path())
            .upsert(None, "example.com", "bot", "pw", OWNER_AGENT, false)
            .unwrap();
        let (state, mock) = state_with_root(tmp.path());
        super::super::open(&state, "t1", "https://example.com/login", false, false)
            .await
            .unwrap();
        // 用 sequence：第一次（autofill）true，之后（探测）false。
        *mock.eval_result.lock().unwrap() = Some("true".into());
        *mock.eval_sequence.lock().unwrap() = vec!["true".into(), "false".into()];
        let outcome = login(
            &state,
            ("test".into(), key(), None),
            "t1",
            None,
            "example.com".into(),
            true,
        )
        .await
        .unwrap();
        assert!(matches!(
            outcome,
            LoginOutcome::Submitted { verified: true, .. }
        ));
        assert!(vault(tmp.path()).list(OWNER_AGENT).unwrap()[0].verified);
    }

    #[tokio::test]
    async fn login_fill_only_when_submit_false_and_errors_without_password_field() {
        let tmp = tempfile::tempdir().unwrap();
        vault(tmp.path())
            .upsert(None, "example.com", "bot", "pw", OWNER_AGENT, false)
            .unwrap();
        let (state, mock) = state_with_root(tmp.path());
        super::super::open(&state, "t1", "https://example.com/login", false, false)
            .await
            .unwrap();
        *mock.eval_result.lock().unwrap() = Some("true".into());
        let outcome = login(
            &state,
            ("test".into(), key(), None),
            "t1",
            None,
            "example.com".into(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(
            outcome,
            LoginOutcome::Filled {
                username: "bot".into()
            }
        );
        assert!(!mock.calls().iter().any(|c| c.starts_with("press_key")));

        *mock.eval_result.lock().unwrap() = Some("false".into());
        assert!(matches!(
            login(
                &state,
                ("test".into(), key(), None),
                "t1",
                None,
                "example.com".into(),
                true
            )
            .await,
            Err(AgentBrowserError::Validation(_))
        ));
    }

    #[tokio::test]
    async fn fill_generated_password_stores_unverified_and_never_returns_secret() {
        let tmp = tempfile::tempdir().unwrap();
        let (state, mock) = state_with_root(tmp.path());
        super::super::open(&state, "t1", "https://example.com/signup", false, false)
            .await
            .unwrap();
        *mock.eval_result.lock().unwrap() = Some("2".into());
        let form = GeneratedPasswordForm {
            domain: "Example.com",
            username: "newbot",
            password_selector: "#pw",
            confirm_selector: Some("#pw2"),
        };
        let outcome = fill_generated_password(&state, "test".into(), key(), None, "t1", None, form)
            .await
            .unwrap();
        assert_eq!(outcome.username, "newbot");
        assert_eq!(outcome.filled_fields, 2);
        let list = vault(tmp.path()).list(OWNER_AGENT).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].domain, "example.com");
        assert!(!list[0].verified);
        let secret = vault(tmp.path()).secret(&list[0].id).unwrap();
        assert_eq!(secret.password.chars().count(), 20);
        assert_eq!(
            state.read().await.redact("t1", secret.password.clone()),
            "***"
        );

        // 选择器不够 → 报错且不入库。
        *mock.eval_result.lock().unwrap() = Some("1".into());
        let short = GeneratedPasswordForm {
            domain: "b.com",
            username: "u",
            ..form
        };
        assert!(matches!(
            fill_generated_password(&state, "test".into(), key(), None, "t1", None, short).await,
            Err(AgentBrowserError::Validation(_))
        ));
        assert_eq!(vault(tmp.path()).list(OWNER_AGENT).unwrap().len(), 1);
    }
}
