//! 出口代填扩展点 `sidecar::upstream::authority::UpstreamAuthority` 的 Me 实现（对齐稿 v0.1 §3.4、§9.3）。
//!
//! 每个出站请求：读宿主的两张地址表和 MH 随包数据，交给 [`upstream_policy::decide`] 判断；
//! 判断要填 Key 时才按 `key_ref` 从当前账号作用域的钥匙串现取明文（先判信任再取 Key）。
//! 读表和取 Key 都是阻塞 IO，整段放进 `spawn_blocking`。作用域每个请求现取，切换账号后立即生效。
//! 要在 sidecar 启动前装（`state::initialize` 里，注册 `AppState` 之前）。

use std::sync::Arc;

use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use zeroize::Zeroizing;

use super::upstream_policy::{self, AuthRef, Decision, Denial};
use super::{me_data, origins, secrets};
use crate::security::credential_registry::{CredentialKind, CredentialLocator};
use crate::security::ApiKeyStore;
use crate::sidecar::upstream::authority::{
    self, HeaderFill, UpstreamAuth, UpstreamAuthority, UpstreamGrant, UpstreamTarget,
};
use crate::state::AccountScope;

struct MeUpstreamAuthority {
    account_scope: Arc<AccountScope>,
    keyring: Arc<ApiKeyStore>,
}

/// 装 Me 的实现。只能装一次（通用层再装返回 `false` 并记日志）。
pub(crate) fn install(account_scope: Arc<AccountScope>, keyring: Arc<ApiKeyStore>) {
    authority::install(Arc::new(MeUpstreamAuthority {
        account_scope,
        keyring,
    }));
}

impl UpstreamAuthority for MeUpstreamAuthority {
    fn authorize<'a>(
        &'a self,
        target: &'a UpstreamTarget,
        auth: Option<&'a UpstreamAuth>,
    ) -> BoxFuture<'a, Result<UpstreamGrant, Denial>> {
        let account_scope = self.account_scope.clone();
        let keyring = self.keyring.clone();
        let target = target.clone();
        let auth = auth.cloned();
        async move {
            tokio::task::spawn_blocking(move || {
                authorize_blocking(&account_scope, &keyring, &target, auth.as_ref())
            })
            .await
            .unwrap_or_else(|error| {
                tracing::error!(%error, "[me-core] upstream authority task failed");
                Err(Denial::auth_unavailable())
            })
        }
        .boxed()
    }
}

fn authorize_blocking(
    account_scope: &AccountScope,
    keyring: &ApiKeyStore,
    target: &UpstreamTarget,
    auth: Option<&UpstreamAuth>,
) -> Result<UpstreamGrant, Denial> {
    let scope = account_scope.snapshot();
    let store_path = origins::store_path(&crate::storage::paths_ext::me_core_dir(&scope.user_root));
    let tables = match origins::snapshot(&store_path) {
        Ok(tables) => tables,
        // 表坏了：带 Key 的一律不填（不猜），不带 Key 的按空表走默认范围。
        Err(error) => {
            tracing::error!(code = %error.code, "[me-core] origin tables unavailable");
            if auth.is_some() {
                return Err(Denial::auth_unavailable());
            }
            origins::Store::default()
        }
    };
    let auth_ref = auth.map(|auth| AuthRef {
        key_ref: &auth.key_ref,
        auth_style: &auth.auth_style,
    });
    let decision = upstream_policy::decide(
        target.method.as_str(),
        target.origin.as_str(),
        &target.path,
        auth_ref,
        &tables,
        me_data::bundled(),
    )?;
    match decision {
        Decision::Open(scope) => Ok(UpstreamGrant { fill: None, scope }),
        Decision::Fill {
            key_ref,
            header,
            prefix,
            scope: grant_scope,
        } => {
            let key = load_key(keyring, &scope, &key_ref)?;
            let (value, redact) = upstream_policy::header_value(&prefix, &key)?;
            Ok(UpstreamGrant {
                fill: Some(HeaderFill {
                    name: header,
                    value,
                    redact,
                }),
                scope: grant_scope,
            })
        }
    }
}

/// 按 `key_ref` 从当前作用域的钥匙串取明文。只读，不改凭据登记表；取不到当作 Key 不可用。
fn load_key(
    keyring: &ApiKeyStore,
    scope: &crate::state::AccountScopeSnapshot,
    key_ref: &str,
) -> Result<Zeroizing<String>, Denial> {
    let (provider, slot) = secrets::parse_key_ref(key_ref).ok_or_else(Denial::auth_unavailable)?;
    let locator = CredentialLocator::for_scope(scope, CredentialKind::ModelApiKey, provider, slot)
        .map_err(|_| Denial::auth_unavailable())?;
    match keyring.load_v2_secret(&locator) {
        Ok(Some(secret)) => Ok(Zeroizing::new(secret)),
        Ok(None) => Err(Denial::auth_unavailable()),
        Err(error) => {
            tracing::warn!(%error, "[me-core] key could not be read from the keychain");
            Err(Denial::auth_unavailable())
        }
    }
}
