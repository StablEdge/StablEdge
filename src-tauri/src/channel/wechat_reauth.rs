//! 从已有微信卡片「重新扫码」：在原账号上原位换凭据，卡片数量不变。
//!
//! 为什么不能按扫到的 bot id 去找账号：iLink 每扫一次都会下发一个新的 bot id。旧实现拿新
//! id 当账号 id 去匹配，必然匹配不到，于是又建了一张卡片——新卡片是默认设置，旧卡片留着
//! 过期的 token 一直报失效。所以这条路径要由前端**显式带上那张卡片的 account_id**，
//! account_id 本身保持不变（对话路由、任务引用、凭据槽位都挂在它上面），只覆盖凭据。
//!
//! 扫码人换了微信号时不直接替换：返回 [`CHANNEL_REAUTH_IDENTITY_CHANGED`](super::codes::CHANNEL_REAUTH_IDENTITY_CHANGED)，凭据暂存
//! 在扫码会话里（有效期见 [`super::wechat_login_session::WECHAT_CONFIRMED_HOLD_TTL`]，且只给这张卡片
//! 用），由用户选择替换或另建一张。
use super::account_commands::require_available_model;
use super::commands::{
    CHANNEL_ACCOUNT_UNKNOWN, CHANNEL_CONFIG_SAVE_FAILED, CHANNEL_SECRET_SAVE_FAILED,
};
use super::config::{ChannelConfig, ConnectorAccountConfig, ConnectorProvider};
use super::wechat_login::{ConfirmedBot, CHANNEL_WECHAT_NO_SESSION, CHANNEL_WECHAT_QR_FAILED};
use super::wechat_reauth_peers::{
    account_digest, drop_replaced_scanner, identity_changed_from, reauthorized_config, ReplaceMode,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::security::ApiKeyStore;
use crate::state::{AccountScopeSnapshot, AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

/// 凭据 JSON 的字段名；连接器（`connector_app/providers/wechat.py`）只读前两个，后两个留给
/// 下次重扫时判断"是不是同一个人、是不是同一个 bot"。
pub(super) const SECRET_BOT_TOKEN: &str = "bot_token";
const SECRET_BASE_URL: &str = "base_url";
const SECRET_BOT_ID: &str = "bot_id";
const SECRET_USER_ID: &str = "user_id";
const REAUTH_OPERATION: &str = "channel_wechat_account_reauthorize";

/// 用这次扫到的凭据替换已有微信账号 `account_id` 的凭据。
///
/// - `model_key`：只在原账号没选过模型时使用（否则宿主拒绝保存）；已有模型不覆盖。
/// - `confirm_identity_change`：扫码人与原账号不是同一个微信号时，第一次调用返回
///   `CHANNEL_REAUTH_IDENTITY_CHANGED`；用户确认替换后以 `true` 重调。
///
/// 权限档、模型、放行会话、外发文件、放行方式全部保留；扫码人补进会话名单，账号重新启用。
/// 用户确认替换（换号）时，原扫码人当初因扫码自动加入的名单条目一并收回（Q357）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn channel_wechat_account_reauthorize(
    state: State<'_, AppState>,
    account_id: String,
    model_key: Option<String>,
    confirm_identity_change: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    // 实现在 `qr_login_core::reauthorize`（终端连接中心共用）；图形版不校验会话 id。
    let confirm = confirm_identity_change;
    super::qr_login_core::reauthorize(&state, None, &account_id, model_key, confirm, &scope_token)
        .await
}

/// 原位替换的全部实现：先写新凭据，再落配置；配置落不下去就把旧凭据写回去。
///
/// 建号命令遇到同一个 bot id 已存在时也走这里，两条入口的原子性要求一样。
/// 收回原扫码人的名单条目与换凭据在同一次 `save()` 里落盘，失败就一起回滚。
pub(super) async fn replace_in_place(
    state: &AppState,
    account_id: &str,
    bot: &ConfirmedBot,
    model_key: Option<String>,
    scope_token: &AccountScopeToken,
    mode: ReplaceMode,
) -> CommandResult<ChannelConfig> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        Some(scope_token),
        REAUTH_OPERATION,
    )?;
    let provider = ConnectorProvider::Wechat.slug();
    let secret = credential_json(bot)?;
    // 查模型目录要走一次 sidecar HTTP，放在拿写锁之前，别让它卡住其它读配置的人。
    let needs_model = {
        let user_config = state.user_config.read().await;
        wechat_account(&user_config.channel_config, account_id)?
            .model()
            .is_none()
    };
    let model = if needs_model {
        Some(require_available_model(state, model_key.as_deref()).await?)
    } else {
        None
    };
    let saved = {
        let mut user_config = state.user_config.write().await;
        let current = user_config.channel_config.clone();
        let mut next = reauthorized_config(&current, account_id, &bot.user_id, model)
            .ok_or_else(unknown_account)?;
        let previous = previous_secret(state, &current, account_id);
        let dropped = if mode.drop_previous_scanner {
            let previous_scanner = secret_field(previous.as_deref(), SECRET_USER_ID);
            drop_replaced_scanner(
                &mut next,
                account_id,
                previous_scanner.as_deref(),
                &bot.user_id,
            )
        } else {
            0
        };
        let bot_changed = secret_field(previous.as_deref(), SECRET_BOT_ID)
            .unwrap_or_else(|| account_id.to_owned())
            != bot.bot_id;
        let scope = state.account_scope_snapshot();
        let root = state.user_root();
        commit_replacement(
            &state.keyring,
            &scope,
            &current,
            account_id,
            &secret,
            previous.as_deref(),
            || {
                user_config.channel_config = next.clone();
                let ok = user_config.save(&root).is_ok();
                if !ok {
                    user_config.channel_config = current.clone();
                }
                ok
            },
        )
        .map_err(|code| SerializableError::new(code, "Failed to replace the WeChat credential"))?;
        // 只记"有没有换 bot"，不记 id：它是账号标识，日志会被随手贴进工单。
        tracing::info!(bot_changed, "wechat credential replaced in place");
        if dropped > 0 {
            // 只记账号摘要与条数；对端 id 与 token 都不进日志。
            tracing::info!(
                account = %account_digest(account_id),
                removed = dropped,
                "wechat scanner changed; revoked the previous scanner's auto-added session"
            );
        }
        next
    };
    // 新 bot 的消息流从头开始；沿用旧游标会让服务端认为那些消息早已投递过。
    state
        .channel
        .forget_provider_cursor(provider, account_id)
        .await;
    state.channel.lifecycle.set_enabled(saved.enabled).await;
    Ok(saved)
}

/// 写新凭据 → `save()` 落配置；`save` 失败就恢复旧凭据（原本没有则删掉新写的），
/// 返回错误码。新凭据写不进去时 `save` 不会被调用，配置与旧凭据都保持原样。
pub(super) fn commit_replacement(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    config: &ChannelConfig,
    account_id: &str,
    secret: &str,
    previous: Option<&str>,
    save: impl FnOnce() -> bool,
) -> Result<(), &'static str> {
    let provider = ConnectorProvider::Wechat.slug();
    keyring
        .store_scoped_channel_secret(scope, provider, account_id, secret)
        .map_err(|error| {
            tracing::warn!(error = %error, "wechat in-place credential write failed");
            CHANNEL_SECRET_SAVE_FAILED
        })?;
    if save() {
        return Ok(());
    }
    let restored = match previous {
        Some(old) => keyring.store_scoped_channel_secret(scope, provider, account_id, old),
        None => keyring.delete_scoped_channel_secret(scope, config, provider, account_id),
    };
    if let Err(error) = restored {
        tracing::warn!(error = %error, "failed to restore the previous wechat credential");
    }
    Err(CHANNEL_CONFIG_SAVE_FAILED)
}

/// 扫码人是否换了一个微信号；判定规则见 [`identity_changed_from`]。
pub(super) fn identity_changed(
    previous_secret: Option<&str>,
    existing: &ConnectorAccountConfig,
    scanner: &str,
) -> bool {
    let known = secret_field(previous_secret, SECRET_USER_ID);
    identity_changed_from(known, existing, scanner)
}

/// 存进 keyring 的微信凭据。
pub(super) fn credential_json(bot: &ConfirmedBot) -> CommandResult<String> {
    serde_json::to_string(&serde_json::json!({
        SECRET_BOT_TOKEN: bot.bot_token,
        SECRET_BASE_URL: bot.base_url,
        SECRET_BOT_ID: bot.bot_id,
        SECRET_USER_ID: bot.user_id,
    }))
    .map_err(|_| {
        SerializableError::new(CHANNEL_WECHAT_QR_FAILED, "Could not encode the credential")
    })
}

fn secret_field(secret: Option<&str>, field: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(secret?)
        .ok()?
        .get(field)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// 当前会话里已确认、且允许这张卡片使用的凭据。
pub(super) async fn held_bot(
    state: &AppState,
    account_id: &str,
) -> CommandResult<(String, ConfirmedBot)> {
    let guard = state.channel.wechat_login().await;
    guard
        .as_ref()
        .filter(|session| {
            session
                .reserved_for()
                .is_none_or(|owner| owner == account_id)
        })
        .and_then(|session| Some((session.id().to_owned(), session.confirmed()?.clone())))
        .ok_or_else(|| {
            SerializableError::new(
                CHANNEL_WECHAT_NO_SESSION,
                "No confirmed WeChat login to save",
            )
        })
}

/// 把暂存的凭据锁给这张卡片；会话已被新一次取码顶掉时什么都不做。
pub(super) async fn reserve(state: &AppState, session_id: &str, account_id: &str) {
    if let Some(session) = state
        .channel
        .wechat_login()
        .await
        .as_mut()
        .filter(|session| session.id() == session_id)
    {
        session.reserve_for(account_id);
    }
}

pub(super) fn wechat_account<'a>(
    config: &'a ChannelConfig,
    account_id: &str,
) -> CommandResult<&'a ConnectorAccountConfig> {
    config
        .accounts
        .iter()
        .find(|account| {
            account.provider == ConnectorProvider::Wechat && account.account_id == account_id
        })
        .ok_or_else(unknown_account)
}

pub(super) fn previous_secret(
    state: &AppState,
    config: &ChannelConfig,
    account_id: &str,
) -> Option<String> {
    let scope = state.account_scope_snapshot();
    let provider = ConnectorProvider::Wechat.slug();
    state
        .keyring
        .load_scoped_channel_secret(&scope, config, provider, account_id)
        .ok()
        .flatten()
}

fn unknown_account() -> SerializableError {
    SerializableError::new(CHANNEL_ACCOUNT_UNKNOWN, "Unknown WeChat account")
}

#[cfg(test)]
#[path = "wechat_reauth_tests.rs"]
mod tests;
