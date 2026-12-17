//! 插件 OAuth 的 `https_relay` 回调模式（通用能力，不认具体插件）。
//!
//! 授权服务器回跳到 UB 的固定回调地址；client id、client secret 与换令牌、刷新令牌都由 UB 的
//! clients 配置决定，宿主只用登录租约（user-first token）调 UB：
//!
//! 1. `GET relay/config` 取 `redirect_uri`、`client_id`、`authorization_endpoint`、`pkce`，授权页
//!    必须与清单声明的一致；
//! 2. 本机生成 state 与 PKCE verifier，`POST relay/begin` 只交 `sha256(state)`；
//! 3. 后台每 2 秒 `POST relay/exchange` 轮询，`done` 时把 UB 转来的令牌照常写进本机钥匙串；
//! 4. 刷新令牌走 `POST relay/refresh`（见 [`renew`]）。
//!
//! 授权期限在本机按 `now + expires_in` 计算；本机取消只停止轮询，不通知 UB。纯终端宿主同样可用：
//! 这里不依赖窗口，也不在 `gui` 特性下。

use std::borrow::Cow;

use super::*;
use crate::plugin::manifest::{PluginOAuthCallbackMode, PluginOAuthResponseMapping};

mod env;
mod http;
mod page;
mod poll;
mod renew;
mod wire;

use env::{HostRelayEnv, RelayEnv};

/// `PluginOAuthBeginResult::callback_mode` 的取值。
pub(super) const CALLBACK_MODE: &str = "https_relay";
/// UB 拒绝当前登录方式（借身份、只读令牌）发起或刷新第三方授权；不重试。
pub(super) const CODE_FORBIDDEN: &str = "PLUGIN_OAUTH_RELAY_FORBIDDEN";
/// UB 没开中转、没有这个插件凭据的条目，或条目与清单声明的授权页不一致。
pub(super) const CODE_NOT_CONFIGURED: &str = "PLUGIN_OAUTH_RELAY_NOT_CONFIGURED";
/// 中转返回了宿主看不懂的结果（参数被拒、state 冲突、响应格式不对）。
pub(super) const CODE_FAILED: &str = "PLUGIN_OAUTH_RELAY_FAILED";
/// UB 约定的轮询间隔。
const POLL_INTERVAL: Duration = Duration::from_secs(2);
/// 无论 UB 给多长，本机最多等这么久。
const MAX_FLOW_SECS: u64 = 900;

/// 中转用的外部依赖（UB 连接、清单复核、等待）；默认是 [`HostRelayEnv`]，测试里换掉。
#[derive(Default)]
pub(super) struct RelaySlot(StdMutex<Option<Arc<dyn RelayEnv>>>);

impl PluginOAuthBroker {
    #[cfg(test)]
    fn set_relay_env(&self, env: Arc<dyn RelayEnv>) {
        *self.relay.0.lock().expect("relay env lock poisoned") = Some(env);
    }

    fn relay_env(&self) -> Arc<dyn RelayEnv> {
        self.relay
            .0
            .lock()
            .expect("relay env lock poisoned")
            .clone()
            .unwrap_or_else(|| Arc::new(HostRelayEnv))
    }
}

pub(super) fn is_https_relay(oauth: &PluginOAuthManifest) -> bool {
    oauth.callback_mode == PluginOAuthCallbackMode::HttpsRelay
}

/// 解析令牌响应用的清单视图。中转下宿主拼的响应体是
/// `{access_token, refresh_token?, expires_in?, token_type?, scope?, client_id, raw}`：令牌字段用默认
/// 指针，`response.metadata` 的指针相对 `raw`（UB 的 `raw_metadata`），另把 `client_id` 写进 metadata。
pub(super) fn parse_view(oauth: &PluginOAuthManifest) -> Cow<'_, PluginOAuthManifest> {
    if !is_https_relay(oauth) {
        return Cow::Borrowed(oauth);
    }
    let mut response = PluginOAuthResponseMapping::default();
    response.metadata = oauth
        .response
        .metadata
        .iter()
        .map(|(name, pointer)| (name.clone(), format!("/raw{pointer}")))
        .collect();
    response
        .metadata
        .insert("client_id".to_owned(), "/client_id".to_owned());
    let mut view = oauth.clone();
    view.response = response;
    Cow::Owned(view)
}

#[cfg(test)]
mod tests_begin;
#[cfg(test)]
mod tests_poll;
#[cfg(test)]
mod tests_refresh;
#[cfg(test)]
mod tests_support;
