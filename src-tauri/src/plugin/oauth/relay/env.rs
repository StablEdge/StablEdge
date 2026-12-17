//! 中转的外部依赖：连 UB（登录租约）、授权了结前复核清单、轮询间的等待。

use super::http::{RelayTransport, ReqwestRelayTransport};
use super::*;
use crate::credentials::password_change_required::{HOST_ERROR_CODE, HOST_ERROR_MESSAGE};
use crate::credentials::{LeaseRequest, TokenScope};

pub trait RelayEnv: Send + Sync {
    /// 拿当前登录的 user-first 租约连 UB。强制改密时先停，不发请求。
    fn connect(&self) -> OAuthFuture<'_, Result<Arc<dyn RelayTransport>, PluginOAuthError>>;

    /// 了结前复核：插件这个版本仍启用、凭据声明仍在。
    fn recheck(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        plugin_version: &str,
        credential_id: &str,
    ) -> Result<PluginCredentialManifest, String> {
        crate::plugin::credentials::declaration_for_enabled_version(
            &scope.user_root,
            plugin_id,
            plugin_version,
            credential_id,
        )
    }

    /// 两次轮询之间的等待。
    fn sleep(&self, duration: Duration) -> OAuthFuture<'_, ()> {
        Box::pin(tokio::time::sleep(duration))
    }
}

/// 生产实现：从宿主状态取登录租约。
pub struct HostRelayEnv;

impl RelayEnv for HostRelayEnv {
    fn connect(&self) -> OAuthFuture<'_, Result<Arc<dyn RelayTransport>, PluginOAuthError>> {
        Box::pin(async {
            let state = crate::host::try_app_state().ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE",
                    "Host state is not ready for the OAuth relay",
                    true,
                )
            })?;
            let broker = &state.credential_broker;
            if broker.password_change_required().await {
                return Err(oauth_error(HOST_ERROR_CODE, HOST_ERROR_MESSAGE, false));
            }
            let lease = broker
                .ensure_lease(LeaseRequest {
                    scope: TokenScope::UserFirst,
                    ..Default::default()
                })
                .await
                .map_err(|error| {
                    oauth_error(
                        error.code(),
                        "Sign-in is required before using the OAuth relay",
                        error.retryable(),
                    )
                })?;
            let transport: Arc<dyn RelayTransport> = Arc::new(ReqwestRelayTransport::new(&lease)?);
            Ok(transport)
        })
    }
}
