//! `login` 选号（Q-80）：唯一账号照旧、多账号未指定 → 需要选号且不填表、指定命中、指定未命中。
//! 只用 tempfile 临时库与 MockBackend。

use super::super::{login, LoginOutcome};
use super::LoginAccount;
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::service::{open, SharedState};
use crate::agent_browser::AgentBrowserState;
use crate::commands::browser_credential::store::{Vault, OWNER_AGENT};
use std::sync::Arc;
use tokio::sync::RwLock;

fn key() -> [u8; 32] {
    [7u8; 32]
}

fn seed(root: &std::path::Path, accounts: &[(&str, &str, &str)]) {
    let vault = Vault::open_with_rekey(root, "test", &key(), None).unwrap();
    for &(domain, username, password) in accounts {
        vault
            .upsert(None, domain, username, password, OWNER_AGENT, true)
            .unwrap();
    }
}

async fn opened_state(root: &std::path::Path) -> (SharedState, Arc<MockBackend>) {
    let mock = Arc::new(MockBackend::default());
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(root.to_path_buf()),
    ));
    open(&state, "t1", "https://example.com/login", false, false)
        .await
        .unwrap();
    // autofill 脚本返回 true（找到了密码框）。
    *mock.eval_result.lock().unwrap() = Some("true".into());
    (state, mock)
}

async fn fill_as(state: &SharedState, username: Option<&str>) -> LoginOutcome {
    let account = LoginAccount::new("example.com", username);
    login(
        state,
        ("test".into(), key(), None),
        "t1",
        None,
        account,
        false,
    )
    .await
    .unwrap()
}

fn evaluated_since(mock: &MockBackend, before: usize) -> bool {
    mock.calls()[before..]
        .iter()
        .any(|call| call.starts_with("evaluate:"))
}

#[tokio::test]
async fn single_account_is_used_without_username() {
    let tmp = tempfile::tempdir().unwrap();
    // 同一账号存两次只剩一条，不会被当成两个候选。
    seed(
        tmp.path(),
        &[
            ("example.com", "bot", "pw-1"),
            ("example.com", "bot", "pw-2"),
        ],
    );
    let (state, mock) = opened_state(tmp.path()).await;
    let before = mock.calls().len();

    let outcome = fill_as(&state, None).await;

    assert_eq!(
        outcome,
        LoginOutcome::Filled {
            username: "bot".into()
        }
    );
    assert!(evaluated_since(&mock, before));
    assert_eq!(state.read().await.redact("t1", "pw-2".into()), "***");
}

#[tokio::test]
async fn several_accounts_without_username_need_a_choice_and_fill_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    seed(
        tmp.path(),
        &[
            ("example.com", "alice", "pw-a"),
            ("www.example.com", "bob", "pw-b"),
            ("www.example.com", "alice", "pw-a2"),
        ],
    );
    let (state, mock) = opened_state(tmp.path()).await;
    let before = mock.calls().len();

    let outcome = fill_as(&state, None).await;

    // 完全相同的域名优先，www 变体随后；同名只列一次。
    assert_eq!(
        outcome,
        LoginOutcome::NeedsAccountChoice {
            candidates: vec!["alice".into(), "bob".into()]
        }
    );
    assert!(!evaluated_since(&mock, before), "填表脚本不应执行");
    // 没有解密任何密码，脱敏集合里也就没有它们。
    assert_eq!(
        state.read().await.redact("t1", "pw-a pw-b".into()),
        "pw-a pw-b"
    );
}

#[tokio::test]
async fn named_account_is_used_when_it_matches() {
    let tmp = tempfile::tempdir().unwrap();
    seed(
        tmp.path(),
        &[
            ("example.com", "alice", "pw-a"),
            ("example.com", "bob", "pw-b"),
        ],
    );
    let (state, mock) = opened_state(tmp.path()).await;
    let before = mock.calls().len();

    let outcome = fill_as(&state, Some(" bob ")).await;

    assert_eq!(
        outcome,
        LoginOutcome::Filled {
            username: "bob".into()
        }
    );
    assert!(evaluated_since(&mock, before));
    assert_eq!(
        state.read().await.redact("t1", "pw-a pw-b".into()),
        "pw-a ***"
    );
}

#[tokio::test]
async fn named_account_that_does_not_match_needs_credentials() {
    let tmp = tempfile::tempdir().unwrap();
    seed(
        tmp.path(),
        &[
            ("example.com", "alice", "pw-a"),
            ("example.com", "bob", "pw-b"),
        ],
    );
    let (state, mock) = opened_state(tmp.path()).await;
    let before = mock.calls().len();

    // 区分大小写：`Alice` 不是 `alice`。
    for wanted in ["carol", "Alice"] {
        let outcome = fill_as(&state, Some(wanted)).await;
        assert_eq!(outcome, LoginOutcome::NeedsCredentials, "username={wanted}");
    }
    assert!(!evaluated_since(&mock, before));
}
