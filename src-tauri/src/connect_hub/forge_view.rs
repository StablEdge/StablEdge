//! 代码托管账号 → 中心里的身份。账号本身就是身份，不迁移、不另存。

use super::catalog::{is_official_host, CatalogEntry};
use super::constants::IDENTITY_FORGE_PREFIX;
use super::types::{
    ConnectCapability, ConnectCapabilityKind as Cap, ConnectCapabilityState as State,
    ConnectIdentity, ConnectIdentityKind, ConnectIdentitySource,
};
use crate::forge::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgePlatform};

/// 代码托管账号在中心里的身份标识。
pub fn identity_id(account_key: &str) -> String {
    format!("{IDENTITY_FORGE_PREFIX}{account_key}")
}

fn source(origin: ForgeAccountOrigin) -> ConnectIdentitySource {
    match origin {
        ForgeAccountOrigin::Manual => ConnectIdentitySource::ManualToken,
        ForgeAccountOrigin::GhImport => ConnectIdentitySource::GhImport,
        ForgeAccountOrigin::DeviceFlow => ConnectIdentitySource::DeviceFlow,
        ForgeAccountOrigin::GlabImport => ConnectIdentitySource::GlabImport,
        ForgeAccountOrigin::GhReference => ConnectIdentitySource::GhReference,
    }
}

/// 任务同步和「派任务进来」只认 github.com 的账号（`issues::forge_credential` 的口径）；
/// GitHub Enterprise 主机上的账号这两项是「暂不支持」。
fn task_side_unsupported(account: &ForgeAccountInfo, kind: Cap) -> bool {
    matches!(kind, Cap::IssueSync | Cap::IssueIntake)
        && account.platform == ForgePlatform::Github
        && !is_official_host(account.platform, &account.host)
}

/// 账号自身的状态，对它支持的每项能力都一样：要重新登录 → 缺权限 → 权限查不出 → 可用。
fn account_state(account: &ForgeAccountInfo) -> State {
    if account.reauth_required {
        State::NeedsReauth
    } else if !account.missing_scopes.is_empty() {
        State::MissingScope
    } else if account.scopes.is_none() {
        State::Unverified
    } else {
        State::Available
    }
}

fn capability(account: &ForgeAccountInfo, entry: &CatalogEntry, kind: Cap) -> ConnectCapability {
    let state = if !entry.supports(kind) || task_side_unsupported(account, kind) {
        State::Unsupported
    } else {
        account_state(account)
    };
    ConnectCapability { kind, state }
}

/// 一个代码托管账号在中心里的样子。`entry` 是它所属平台的目录项。
pub fn identity(account: &ForgeAccountInfo, entry: &CatalogEntry) -> ConnectIdentity {
    ConnectIdentity {
        id: identity_id(&account.key),
        host: Some(account.host.clone()),
        official: is_official_host(account.platform, &account.host),
        insecure_http: account.allow_insecure_http,
        display_name: Some(account.login.clone()),
        kind: ConnectIdentityKind::Personal,
        source: source(account.origin),
        added_at: Some(account.added_at.clone()).filter(|at| !at.trim().is_empty()),
        forge_account_key: Some(account.key.clone()),
        scopes: account.scopes.clone(),
        missing_scopes: account.missing_scopes.clone(),
        capabilities: entry
            .kinds()
            .map(|kind| capability(account, entry, kind))
            .collect(),
        cli_check_issue: account.cli_check_issue,
    }
}
