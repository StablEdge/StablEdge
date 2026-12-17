//! 卸载并勾选「同时删除数据」时清插件凭据（P58）。库行与数据目录的清理在 [`super::purge_data`]。
use crate::commands::error::SerializableError;
use crate::plugin::generated_protocol::errors::PLUGIN_UNINSTALL_FAILED;
use crate::plugin::registry::PluginRecord;
use crate::state::AppState;

const CREDENTIAL_PURGE_FAILED_MESSAGE: &str = "插件凭据删除失败，请重试卸载";
const STEP_SECRET: &str = "keyring_secret";
const STEP_OAUTH_SESSION: &str = "oauth_session";
const STEP_OAUTH_CLIENT_SECRET: &str = "oauth_client_secret";

/// 一项凭据删除：日志里的步骤名 + 按凭据 id 删除。
type CredentialDelete<'a> = (&'static str, &'a dyn Fn(&str) -> Result<(), String>);

/// 「同时删除数据」时清掉插件各凭据的 keyring 密钥、OAuth 会话与 OAuth client secret（P58）。
/// 卸载在作废 Worker 授权、插件包隔离这些不可回退的步骤之前调它：有一项删不掉就整次卸载失败、可重试，
/// 不能让凭据留在系统 Keyring 里而卸载显示成功。三个删除对「不存在」都按成功处理，重试安全。
pub(crate) fn purge_before_uninstall(
    state: &AppState,
    record: &PluginRecord,
    purge_data: bool,
) -> Result<(), SerializableError> {
    if !purge_data {
        return Ok(());
    }
    let scope = state.account_scope_snapshot();
    let plugin_id = record.plugin_id.as_str();
    let secret = |id: &str| {
        state
            .keyring
            .delete_v2_plugin_secret(&scope, plugin_id, id)
            .map_err(|error| error.to_string())
    };
    let session = |id: &str| {
        state
            .plugin_oauth
            .disconnect(&scope, plugin_id, id)
            .map_err(|error| error.to_string())
    };
    let client_secret = |id: &str| {
        state
            .plugin_oauth
            .delete_client_secret(&scope, plugin_id, id)
            .map_err(|error| error.to_string())
    };
    let steps: [CredentialDelete<'_>; 3] = [
        (STEP_SECRET, &secret),
        (STEP_OAUTH_SESSION, &session),
        (STEP_OAUTH_CLIENT_SECRET, &client_secret),
    ];
    let ids = record
        .manifest
        .credentials
        .iter()
        .map(|item| item.id.as_str());
    if purge_each(plugin_id, ids, &steps) == 0 {
        return Ok(());
    }
    Err(SerializableError::retryable(
        PLUGIN_UNINSTALL_FAILED,
        CREDENTIAL_PURGE_FAILED_MESSAGE,
    ))
}

/// 每个凭据的每一步都照删（前一项失败不跳过后面的），失败逐项记 warn，返回失败项数。
fn purge_each<'a>(
    plugin_id: &str,
    credential_ids: impl IntoIterator<Item = &'a str>,
    steps: &[CredentialDelete<'_>],
) -> usize {
    let mut failures = 0;
    for credential_id in credential_ids {
        for (step, delete) in steps {
            if let Err(error) = delete(credential_id) {
                failures += 1;
                tracing::warn!(
                    plugin_id,
                    credential_id,
                    step,
                    %error,
                    "failed to delete plugin credential during purge"
                );
            }
        }
    }
    failures
}

#[cfg(test)]
mod tests {
    use super::*;

    /// P58：一项删不掉也照删其余各项，并把失败项数报给调用方（调用方据此让卸载失败、可重试）。
    #[test]
    fn credential_purge_tries_every_step_and_counts_failures() {
        let calls = std::cell::RefCell::new(Vec::new());
        let ok = |id: &str| -> Result<(), String> {
            calls.borrow_mut().push(format!("ok:{id}"));
            Ok(())
        };
        let broken = |id: &str| -> Result<(), String> {
            calls.borrow_mut().push(format!("broken:{id}"));
            Err("keyring unavailable".to_owned())
        };
        let steps: [CredentialDelete<'_>; 2] = [(STEP_SECRET, &broken), (STEP_OAUTH_SESSION, &ok)];
        assert_eq!(purge_each("demo", ["a", "b"], &steps), 2);
        assert_eq!(
            calls.into_inner(),
            vec!["broken:a", "ok:a", "broken:b", "ok:b"]
        );
    }

    #[test]
    fn credential_purge_without_failures_or_credentials_reports_zero() {
        let ok = |_: &str| -> Result<(), String> { Ok(()) };
        let steps: [CredentialDelete<'_>; 1] = [(STEP_OAUTH_CLIENT_SECRET, &ok)];
        assert_eq!(purge_each("demo", ["a"], &steps), 0);
        assert_eq!(purge_each("demo", std::iter::empty(), &steps), 0);
    }
}
