//! 设备码令牌的刷新：使用前距过期不足 [`REFRESH_LEAD_SECS`](oc::REFRESH_LEAD_SECS) 秒、或平台返回 401 时刷新一次。
//!
//! - 只发 `client_id + grant_type=refresh_token + refresh_token`（设备码令牌刷新不需要 client secret）；
//! - 成功：新的 access / refresh / 过期时间整组写回同一个 Keyring 槽位（一次写入）；
//! - 刷新令牌无效或已过期（`bad_refresh_token` / `invalid_grant`）：删除槽位、账号标记「需要重新登录」，
//!   返回 `FORGE_REAUTH_REQUIRED`；网络错误原样返回（可重试，不动存储）；
//! - 原文槽位（手填 / 导入 / 不带 refresh_token 的设备码令牌）视为永久令牌，不刷新；
//!   只有「跟随 GitHub CLI 登录」的账号例外：槽位里的原文只是缓存，使用前向 gh 核对
//!   （[`crate::forge::gh_reference`]）；
//! - 同一账号的刷新按账号键串行（GitHub 的 refresh token 只能用一次，并发刷新会让后到者失败）。

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, LazyLock, Mutex};

use super::constants as oc;
use super::http::{self, TokenGrant, TokenReply};
use crate::forge::accounts::connect;
use crate::forge::api::ForgeApi;
use crate::forge::codes;
use crate::forge::constants as c;
use crate::forge::gh_reference;
use crate::forge::secret_slot::{OAuthSecret, SlotSecret, OAUTH_SLOT_KIND};
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgeError, ForgeResult};

static LOCKS: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(Default::default);

/// 按 Keyring 条目名取这个账号的串行锁（设备码刷新与向 gh 核对共用）。
pub(crate) fn lock_for(entry: &str) -> Arc<tokio::sync::Mutex<()>> {
    LOCKS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(entry.to_string())
        .or_default()
        .clone()
}

pub fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

fn add_secs(now: i64, secs: u64) -> i64 {
    now.saturating_add(i64::try_from(secs).unwrap_or(i64::MAX))
}

/// 令牌组 → 槽位内容：带 refresh_token 时写信封，否则写原文（按永久令牌处理）。
pub fn slot_from_grant(grant: &TokenGrant, client_id: &str, now: i64) -> SlotSecret {
    match &grant.refresh_token {
        None => SlotSecret::Plain(grant.access_token.clone()),
        Some(refresh) => SlotSecret::OAuth(OAuthSecret {
            kind: OAUTH_SLOT_KIND.into(),
            access_token: grant.access_token.clone(),
            refresh_token: refresh.clone(),
            expires_at: add_secs(now, grant.expires_in.unwrap_or(oc::DEFAULT_EXPIRES_IN_SECS)),
            refresh_expires_at: grant.refresh_token_expires_in.map(|s| add_secs(now, s)),
            client_id: client_id.to_string(),
        }),
    }
}

fn reauth(store: &AccountStore, key: &str) -> ForgeError {
    if let Err(error) = store.mark_reauth_required(key) {
        tracing::warn!(target: c::LOG_TARGET, code = error.code, "mark reauth failed");
    }
    ForgeError::new(
        codes::REAUTH_REQUIRED,
        "GitHub 登录已过期，请在设置里重新用设备码登录".into(),
    )
}

fn connect_with(
    store: &AccountStore,
    account: &ForgeAccountInfo,
    token: String,
) -> ForgeResult<ForgeApi> {
    connect(
        store,
        account.platform,
        &account.host,
        token,
        account.allow_insecure_http,
    )
}

/// 用账号的令牌构造 API；设备码令牌快过期时先刷新，跟随 GitHub CLI 登录的账号先向 gh 核对
/// （其余原文令牌与旧账号行为不变）。
pub async fn api_fresh(store: &AccountStore, account: &ForgeAccountInfo) -> ForgeResult<ForgeApi> {
    let (token, _) = fresh_token(store, &account.key, false).await?;
    connect_with(store, account, token)
}

/// 调一次平台 API；可刷新的设备码令牌、跟随 GitHub CLI 登录的账号遇到 401（`FORGE_TOKEN_INVALID`）时
/// 刷新（或向 gh 核对）后重试一次。
/// 401 表示请求没有生效，创建类操作重试也不会重复创建。
// 平台联动（`forge::workflow` 的命名空间 / 建仓 / 合并请求 / CI）经这里调平台 API，
// 图形版命令与终端桥（`forge.platform.*`）共用。
pub async fn call_with_refresh<T, F, Fut>(
    store: &AccountStore,
    account: &ForgeAccountInfo,
    op: F,
) -> ForgeResult<T>
where
    F: Fn(ForgeApi) -> Fut,
    Fut: Future<Output = ForgeResult<T>>,
{
    let (token, refreshed) = fresh_token(store, &account.key, false).await?;
    match op(connect_with(store, account, token)?).await {
        Err(e)
            if e.code == codes::TOKEN_INVALID && !refreshed && refreshable(store, &account.key) =>
        {
            let (token, _) = fresh_token(store, &account.key, true).await?;
            op(connect_with(store, account, token)?).await
        }
        other => other,
    }
}

fn refreshable(store: &AccountStore, key: &str) -> bool {
    matches!(store.secret(key), Ok(SlotSecret::OAuth(_))) || gh_reference::is_reference(store, key)
}

/// 后台任务（任务同步、外部任务准入）走同步的取凭据链，进入前先把快过期的设备码令牌刷新掉、
/// 把跟随 GitHub CLI 登录的账号核对一遍。只处理这两种账号；失败只记日志（取凭据时按「令牌缺失 /
/// 无效」照常处理）。
pub async fn refresh_due(store: &AccountStore) {
    let Ok(accounts) = store.list() else {
        return;
    };
    let due = accounts.iter().filter(|a| {
        let follows = matches!(
            a.origin,
            ForgeAccountOrigin::DeviceFlow | ForgeAccountOrigin::GhReference
        );
        follows && !a.reauth_required
    });
    for account in due {
        if let Err(error) = fresh_token(store, &account.key, false).await {
            tracing::info!(target: c::LOG_TARGET, stage = "refresh_due", code = error.code, "refresh skipped");
        }
    }
}

/// 取可用的 access token：快过期就先刷新（`force` 为真时只要可刷新就刷新，用于 401 后重试）。
/// 原文槽位交给 [`gh_reference::fresh_plain`]：普通账号原样返回，跟随 GitHub CLI 登录的账号先核对。
/// 返回 `(令牌, 是否刚刷新过)`。
pub async fn fresh_token(
    store: &AccountStore,
    key: &str,
    force: bool,
) -> ForgeResult<(String, bool)> {
    let SlotSecret::OAuth(secret) = store.secret(key)? else {
        return gh_reference::fresh_plain(store, key, force).await;
    };
    if !force && secret.expires_at - now_secs() > oc::REFRESH_LEAD_SECS {
        return Ok((secret.access_token, false));
    }
    let lock = lock_for(&store.entry_name(key));
    let _guard = lock.lock().await;
    // 等锁期间可能已被别的调用刷新过：重读一次，令牌变了就直接用。
    let SlotSecret::OAuth(current) = store.secret(key)? else {
        return Ok((store.token(key)?, false));
    };
    if current.access_token != secret.access_token {
        return Ok((current.access_token, true));
    }
    if current
        .refresh_expires_at
        .is_some_and(|at| at <= now_secs())
    {
        return Err(reauth(store, key));
    }
    let fields = [
        (oc::FIELD_CLIENT_ID, current.client_id.as_str()),
        (oc::FIELD_GRANT_TYPE, oc::GRANT_REFRESH_TOKEN),
        (oc::FIELD_REFRESH_TOKEN, current.refresh_token.as_str()),
    ];
    let value = http::post_form(super::oauth_base(store), oc::TOKEN_PATH, &fields).await?;
    match http::parse_token_reply(&value)? {
        TokenReply::Granted(grant) => {
            let slot = match grant.refresh_token {
                Some(_) => slot_from_grant(&grant, &current.client_id, now_secs()),
                // 平台没回新的 refresh_token 时沿用旧的（仍按信封保存，保持可刷新）。
                None => SlotSecret::OAuth(OAuthSecret {
                    access_token: grant.access_token.clone(),
                    expires_at: add_secs(
                        now_secs(),
                        grant.expires_in.unwrap_or(oc::DEFAULT_EXPIRES_IN_SECS),
                    ),
                    ..current.clone()
                }),
            };
            store.replace_secret(key, &slot)?;
            Ok((slot.access_token().to_string(), true))
        }
        TokenReply::Error(error)
            if error == oc::ERR_BAD_REFRESH_TOKEN || error == oc::ERR_INVALID_GRANT =>
        {
            Err(reauth(store, key))
        }
        TokenReply::Error(error) => {
            tracing::info!(target: c::LOG_TARGET, stage = "refresh", error = %error, "refresh rejected");
            Err(ForgeError::new(
                codes::API_FAILED,
                "GitHub 刷新登录失败".into(),
            ))
        }
    }
}
