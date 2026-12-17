//! 「这条渠道对话背后的账号被授予了多大权限」的反查。
//!
//! 远端 agent 只知道自己在哪条对话里。要不要放行一件事，取决于**用户当初给这个账号选的
//! 权限档**，而不是模型此刻的判断——所以判定必须在宿主这一侧做，且以对话为入口反查。
//!
//! 沿用 [`super::peer_route`] 的那道闸：一条从没来过消息的对话没有活跃路由，也就没有可
//! 归属的账号，此时一律按「查不到」处理（拒绝），而不是回落到某个默认档。

use super::config::{ChannelConfig, RemotePermission};
use super::ChannelService;

/// 这条对话背后账号的权限档；对话没有活跃路由、账号已被删或已停用时返回 `None`。
pub async fn permission_for_thread(
    channel: &ChannelService,
    config: &ChannelConfig,
    thread_id: &str,
) -> Option<RemotePermission> {
    let route = channel.peer_route(thread_id).await?;
    config
        .accounts
        .iter()
        .find(|item| item.provider == route.provider.into() && item.account_id == route.account_id)
        .filter(|item| item.enabled)
        .map(|item| item.permission)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::config::ConnectorAccountConfig;
    use crate::channel::generated_outbound::ChannelProvider;
    use crate::channel::peer_route::PeerRoute;
    use crate::state::{AccountScope, AccountScopeSnapshot};
    use std::sync::Arc;

    fn service() -> ChannelService {
        let dir = tempfile::tempdir().expect("tempdir");
        let account_scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
            tenant_id: "tenant".into(),
            user_id: "user".into(),
            user_hash: "hash".into(),
            user_root: dir.path().to_path_buf(),
            ..Default::default()
        }));
        ChannelService::new(dir.path().to_path_buf(), account_scope, true)
    }

    fn config(enabled: bool, permission: RemotePermission) -> ChannelConfig {
        ChannelConfig {
            enabled: true,
            accounts: vec![ConnectorAccountConfig {
                provider: crate::channel::config::ConnectorProvider::Lark,
                account_id: "cli_app".into(),
                enabled,
                permission,
                allow_send_files: false,
                peer_approval: Default::default(),
                outbound_peer_allowlist: vec![],
                model_key: None,
                proxy_url: None,
            }],
        }
    }

    async fn with_route(channel: &ChannelService, thread_id: &str) {
        channel
            .remember_route(
                thread_id,
                PeerRoute {
                    provider: ChannelProvider::Lark,
                    account_id: "cli_app".into(),
                    peer: serde_json::json!({"type": "dm", "id": "oc-1"}),
                    reply_target: serde_json::json!({}),
                },
            )
            .await;
    }

    #[tokio::test]
    async fn a_thread_that_never_spoke_has_no_authority() {
        let channel = service();
        assert_eq!(
            permission_for_thread(&channel, &config(true, RemotePermission::Full), "channel-x")
                .await,
            None
        );
    }

    #[tokio::test]
    async fn the_account_profile_is_what_counts() {
        let channel = service();
        with_route(&channel, "channel-lark-1").await;
        assert_eq!(
            permission_for_thread(
                &channel,
                &config(true, RemotePermission::WorkspaceWrite),
                "channel-lark-1"
            )
            .await,
            Some(RemotePermission::WorkspaceWrite)
        );
    }

    // 账号停用后旧对话可能还留着路由；那时它不该继续携带任何权限。
    #[tokio::test]
    async fn a_disabled_account_carries_no_authority() {
        let channel = service();
        with_route(&channel, "channel-lark-1").await;
        assert_eq!(
            permission_for_thread(
                &channel,
                &config(false, RemotePermission::Full),
                "channel-lark-1"
            )
            .await,
            None
        );
    }
}
