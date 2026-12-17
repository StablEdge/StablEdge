//! 扫码接入的实现（不带 tauri 类型）：取码、轮询、取消、用扫到的凭据建号、在已有账号上重新扫码。
//!
//! 从 `wechat_commands.rs` / `wechat_reauth.rs` 的命令体里原样搬出：图形版命令和终端连接中心
//! （`tui_bridge/manage/connect`）都调这里。哪个渠道能扫码只看
//! [`ConnectorProvider::supports_qr_login`]，调用方先判，这里不按渠道名分支。
//!
//! **凭据永远不出宿主进程**：轮询确认后它落在扫码会话里，建号时直接写 keyring；调用方只拿得到
//! 会话 id、账号 id 与状态。取码返回的 `content` 是带登录令牌的链接，调用方只能拿去画码，不能外发。

use super::account_commands::{create_account as create_with_secret, require_available_model};
use super::config::{
    ChannelConfig, ConnectorAccountConfig, ConnectorProvider, PeerBinding, RemotePermission,
};
use super::wechat_login::{
    self, ConfirmedBot, WechatQrPoll, WechatQrState, CHANNEL_WECHAT_NO_SESSION,
};
use super::wechat_reauth::{
    credential_json, held_bot, identity_changed, previous_secret, replace_in_place, reserve,
    wechat_account, SECRET_BOT_TOKEN,
};
use super::wechat_reauth_peers::ReplaceMode;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};

/// 扫码建号 / 重扫用的渠道（目前只有它的凭据由扫码换来）。
const QR_PROVIDER: ConnectorProvider = ConnectorProvider::Wechat;
const QR_START_FAILED_MESSAGE: &str = "Could not obtain a WeChat login QR code";
const POLL_FAILED_MESSAGE: &str = "WeChat login polling failed";
const NO_SESSION_MESSAGE: &str = "No WeChat login is in progress";
const NO_CONFIRMED_MESSAGE: &str = "No confirmed WeChat login to save";
const IDENTITY_CHANGED_MESSAGE: &str = "The QR code was scanned by a different WeChat user";

/// 新取的码：会话 id 和服务端给的码内容（带登录令牌，只能画成码）。
pub(crate) struct QrStart {
    pub session_id: String,
    pub content: String,
}

fn no_session(message: &'static str) -> SerializableError {
    SerializableError::new(CHANNEL_WECHAT_NO_SESSION, message)
}

/// 取一张新码并开始一次扫码会话；重复调用会丢弃上一张。
pub(crate) async fn start(state: &AppState) -> CommandResult<QrStart> {
    let known = known_bot_tokens(state).await;
    let (session, content) = wechat_login::start(known)
        .await
        .map_err(|code| SerializableError::retryable(code, QR_START_FAILED_MESSAGE))?;
    let session_id = session.id().to_owned();
    let mut guard = state.channel.wechat_login().await;
    // 两次取码同时在飞时，先发的那次可能后回来。让它覆盖后发的那次，就会出现"界面画着新
    // 码、宿主轮询旧码"——扫哪张都不会有反应。这里只认序号。
    if guard
        .as_ref()
        .is_none_or(|current| session.supersedes(current))
    {
        *guard = Some(session);
    }
    Ok(QrStart {
        session_id,
        content,
    })
}

/// 轮询一轮扫码状态（服务端最多 hold 约 35 秒）；`verify_code` 是用户抄进来的数字配对码。
pub(crate) async fn poll(
    state: &AppState,
    session_id: &str,
    verify_code: Option<&str>,
) -> CommandResult<WechatQrPoll> {
    let mut guard = state.channel.wechat_login().await;
    let session = guard
        .as_mut()
        .filter(|session| session.id() == session_id)
        .ok_or_else(|| no_session(NO_SESSION_MESSAGE))?;
    if let Some(code) = verify_code {
        session.submit_verify_code(code);
    }
    let poll = wechat_login::poll(session)
        .await
        .map_err(|code| SerializableError::retryable(code, POLL_FAILED_MESSAGE))?;
    if poll.state == WechatQrState::Confirmed {
        // 只记状态，不记 bot id：它是账号标识，日志会被随手贴进工单。
        tracing::info!("qr login confirmed; credential held for account creation");
    }
    Ok(poll)
}

/// 放弃这次扫码（已确认的凭据一并丢掉）。只取消自己那一次，不碰后来取的码。
pub(crate) async fn cancel(state: &AppState, session_id: &str) {
    let mut guard = state.channel.wechat_login().await;
    if guard
        .as_ref()
        .is_some_and(|session| session.id() == session_id)
    {
        *guard = None;
    }
}

/// 当前会话里已确认的凭据；`expected_session` 给了就必须是那一次（终端传，图形版不传）。
async fn confirmed_bot(
    state: &AppState,
    expected_session: Option<&str>,
) -> CommandResult<ConfirmedBot> {
    let guard = state.channel.wechat_login().await;
    Ok(guard
        .as_ref()
        .filter(|session| expected_session.is_none_or(|id| session.id() == id))
        .and_then(|session| session.confirmed())
        .ok_or_else(|| no_session(NO_CONFIRMED_MESSAGE))?
        .clone())
}

/// 扫到的凭据要建成的账号：扫码人直接进会话名单（服务端已经给了他的 id，不用再敲一次门）。
fn scanned_account(
    bot: &ConfirmedBot,
    permission: RemotePermission,
    model_key: String,
) -> ConnectorAccountConfig {
    ConnectorAccountConfig {
        provider: QR_PROVIDER,
        account_id: bot.bot_id.clone(),
        enabled: true,
        permission,
        // 与其它渠道的接入向导一致：默认不许外发文件，要开在账号详情里开。
        allow_send_files: false,
        peer_approval: Default::default(),
        outbound_peer_allowlist: if bot.user_id.is_empty() {
            Vec::new()
        } else {
            vec![PeerBinding::auto_scanned(bot.user_id.clone())]
        },
        model_key: Some(model_key),
        proxy_url: None,
    }
}

/// 用刚扫到的凭据建账号。服务端万一回了一个本机已有的 bot id，不建重复账号，原位换凭据。
pub(crate) async fn create_account(
    state: &AppState,
    expected_session: Option<&str>,
    permission: RemotePermission,
    model_key: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    let model_key = require_available_model(state, Some(model_key)).await?;
    let bot = confirmed_bot(state, expected_session).await?;
    let secret = credential_json(&bot)?;
    let account = scanned_account(&bot, permission, model_key);
    let known = is_configured_account(
        &state.user_config.read().await.channel_config,
        &account.account_id,
    );
    let config = if known {
        // 建号入口（含换号时选「新增」）不收回任何名单条目。
        let mode = ReplaceMode::default();
        replace_in_place(
            state,
            &bot.bot_id,
            &bot,
            account.model_key,
            scope_token,
            mode,
        )
        .await?
    } else {
        create_with_secret(state, account, &secret, scope_token).await?
    };
    // 成功之后才丢会话：写 keyring 失败时凭据还有用，用户重试一次就行，不必再扫一遍码。
    *state.channel.wechat_login().await = None;
    Ok(config)
}

/// 在已有账号 `account_id` 上用这次扫到的凭据原位换凭据，卡片数量不变。
///
/// 扫码人换了号且 `confirm_identity_change` 为假时回 `CHANNEL_REAUTH_IDENTITY_CHANGED`，
/// 凭据暂存给这张卡片，用户确认后以真重调。
pub(crate) async fn reauthorize(
    state: &AppState,
    expected_session: Option<&str>,
    account_id: &str,
    model_key: Option<String>,
    confirm_identity_change: bool,
    scope_token: &AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    let account_id = account_id.trim().to_owned();
    let (session_id, bot) = held_bot(state, &account_id).await?;
    if expected_session.is_some_and(|expected| expected != session_id) {
        return Err(no_session(NO_CONFIRMED_MESSAGE));
    }
    if !confirm_identity_change {
        let current = state.user_config.read().await.channel_config.clone();
        let existing = wechat_account(&current, &account_id)?;
        let previous = previous_secret(state, &current, &account_id);
        if identity_changed(previous.as_deref(), existing, &bot.user_id) {
            reserve(state, &session_id, &account_id).await;
            tracing::info!("qr re-scan came from another user; waiting for the choice");
            return Err(SerializableError::new(
                super::codes::CHANNEL_REAUTH_IDENTITY_CHANGED,
                IDENTITY_CHANGED_MESSAGE,
            ));
        }
    }
    let replace = ReplaceMode {
        drop_previous_scanner: confirm_identity_change,
    };
    let config =
        replace_in_place(state, &account_id, &bot, model_key, scope_token, replace).await?;
    cancel(state, &session_id).await;
    Ok(config)
}

/// 扫到的 bot 是否已经是本机的一张扫码卡片：是就原位换凭据，否则新建。
pub(crate) fn is_configured_account(config: &ChannelConfig, bot_id: &str) -> bool {
    config
        .accounts
        .iter()
        .any(|existing| existing.provider == QR_PROVIDER && existing.account_id == bot_id)
}

/// 已配好的扫码账号的 bot token：取码时带上，服务端据此认出"已经绑过"。读不出的账号跳过。
async fn known_bot_tokens(state: &AppState) -> Vec<String> {
    let config = state.user_config.read().await.channel_config.clone();
    let scope = state.account_scope_snapshot();
    config
        .accounts
        .iter()
        .filter(|account| account.provider == QR_PROVIDER)
        .filter_map(|account| {
            state
                .keyring
                .load_scoped_channel_secret(
                    &scope,
                    &config,
                    QR_PROVIDER.slug(),
                    &account.account_id,
                )
                .ok()
                .flatten()
        })
        .filter_map(|secret| bot_token(&secret))
        .collect()
}

/// 从存进 keyring 的凭据（一小段 JSON，连接器侧按同样形状解）里取出 bot token。
pub(crate) fn bot_token(secret: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(secret)
        .ok()?
        .get(SECRET_BOT_TOKEN)
        .and_then(serde_json::Value::as_str)
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
#[path = "qr_login_core_tests.rs"]
mod tests;
