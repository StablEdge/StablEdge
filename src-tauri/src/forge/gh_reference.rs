//! 「跟随 GitHub CLI 登录」的账号（Q-150，高级选项；默认仍是导入副本）。
//!
//! 这种账号不另存一份独立的令牌：Keyring 槽位里放的是「上次从 gh 读到的令牌」，只当缓存。
//! 取令牌时（[`super::oauth::refresh::fresh_token`]）先向 gh 核对一次：
//!
//! - gh 给的令牌和缓存一样：照用；
//! - 不一样：向平台核对新令牌是谁。还是同一个账号（不区分大小写）就把槽位和账号的权限信息原位换掉；
//!   是别的账号，或平台不认这个令牌，就停用——删掉缓存、账号标记「需要重新连接」，
//!   返回 `FORGE_REAUTH_REQUIRED`；
//! - gh 明确说没有登录这台服务器，或换成了它自己定期更换的短期令牌：同样停用；
//! - gh 跑不起来（没安装、超时、读写失败）或平台这会儿连不上：这次核对不了，沿用缓存、记日志。
//!   gh 连着多次或很久都跑不起来时，在账号上提示用户（[`super::gh_reference_health`]，Q-165）。
//!
//! 同一个账号两次核对之间至少隔 [`c::GH_REFERENCE_CHECK_INTERVAL`]；平台回 401 之后的那一次
//! （`force`）不受限制。走同步取凭据链（`AccountStore::token`）的后台任务读到的是缓存，它们进入前
//! 调的 [`super::oauth::refresh::refresh_due`] 会先把这种账号核对一遍。
//! 核对按账号串行，和设备码令牌的刷新共用同一把锁。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use super::accounts::{verify_account, AccountAddInput};
use super::cli::CliHost;
use super::codes;
use super::constants as c;
use super::gh_import;
use super::gh_reference_health as health;
use super::oauth::refresh::lock_for;
use super::store::AccountStore;
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgeError, ForgeResult};

/// 每个账号（按 Keyring 条目名）上次向 gh 核对的时刻；只在内存里，重启后第一次使用会再核对。
static CHECKED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

fn check_due(entry: &str) -> bool {
    CHECKED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(entry)
        .is_none_or(|at| at.elapsed() >= c::GH_REFERENCE_CHECK_INTERVAL)
}

/// 记下刚核对过（刚从 gh 读到令牌并保存成账号时也算）。
pub fn mark_checked(entry: &str) {
    CHECKED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(entry.to_string(), Instant::now());
}

fn forget_check(entry: &str) {
    CHECKED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(entry);
}

/// 向 gh 问到的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GhLogin {
    /// gh 在这台服务器上登录着，这是它的令牌。
    Token(String),
    /// gh 明确说没有登录这台服务器。
    NotLoggedIn,
    /// gh 换成了它自己定期更换的短期令牌。
    ShortLived,
    /// gh 跑不起来或没跑完：这次核对不了。
    Unavailable,
}

/// 把读 gh 令牌的结果归成四类。
pub fn classify(result: ForgeResult<String>) -> GhLogin {
    match result {
        Ok(token) => GhLogin::Token(token),
        Err(e) if e.code == codes::GH_NOT_LOGGED_IN => GhLogin::NotLoggedIn,
        Err(e) if e.code == codes::GH_TOKEN_EXPIRING => GhLogin::ShortLived,
        Err(_) => GhLogin::Unavailable,
    }
}

/// 停用：删掉缓存的令牌，账号保留并标记「需要重新连接」。
fn detach(store: &AccountStore, key: &str, reason: &'static str) -> ForgeError {
    tracing::info!(target: c::LOG_TARGET, stage = "gh_reference", reason, "account detached");
    if let Err(error) = store.mark_reauth_required(key) {
        tracing::warn!(target: c::LOG_TARGET, code = error.code, "mark reauth failed");
    }
    ForgeError::new(
        codes::REAUTH_REQUIRED,
        "GitHub CLI 的登录变了或已退出，请重新连接这个账号".into(),
    )
}

/// 拿向 gh 问到的结果和缓存对一遍，返回 `(该用的令牌, 是否刚换过)`。不起子进程，规则见模块说明。
pub async fn reconcile(
    store: &AccountStore,
    account: &ForgeAccountInfo,
    cached: String,
    login: GhLogin,
) -> ForgeResult<(String, bool)> {
    let token = match login {
        GhLogin::Token(token) if token == cached => return Ok((cached, false)),
        GhLogin::Token(token) => token,
        GhLogin::NotLoggedIn => return Err(detach(store, &account.key, "not_logged_in")),
        GhLogin::ShortLived => return Err(detach(store, &account.key, "short_lived")),
        GhLogin::Unavailable => {
            tracing::info!(target: c::LOG_TARGET, stage = "gh_reference", "gh unavailable, using cached token");
            return Ok((cached, false));
        }
    };
    let input = AccountAddInput {
        platform: account.platform,
        host: &account.host,
        token: &token,
        allow_insecure_http: account.allow_insecure_http,
    };
    match verify_account(store, &input, ForgeAccountOrigin::GhReference).await {
        Ok(fresh) if fresh.login.eq_ignore_ascii_case(&account.login) => {
            // 键、账号名、添加时间沿用原来的：平台回的大小写可能不同，键变了别处存的选择就对不上了。
            let updated = ForgeAccountInfo {
                key: account.key.clone(),
                login: account.login.clone(),
                added_at: account.added_at.clone(),
                ..fresh
            };
            store.replace_account(updated, &token)?;
            tracing::info!(target: c::LOG_TARGET, stage = "gh_reference", "token followed gh");
            Ok((token, true))
        }
        Ok(_) => Err(detach(store, &account.key, "other_login")),
        Err(e) if e.code == codes::TOKEN_INVALID => {
            Err(detach(store, &account.key, "token_rejected"))
        }
        Err(e) => {
            // 平台这会儿连不上或限流：核对不了，沿用缓存；下次使用时再核对。
            tracing::info!(target: c::LOG_TARGET, stage = "gh_reference", code = e.code, "verify skipped, using cached token");
            forget_check(&store.entry_name(&account.key));
            Ok((cached, false))
        }
    }
}

/// 这个账号是不是跟随 GitHub CLI 登录的（账号不存在、索引读不出都算不是）。
pub fn is_reference(store: &AccountStore, key: &str) -> bool {
    store
        .find(key)
        .is_ok_and(|a| a.origin == ForgeAccountOrigin::GhReference)
}

/// 取原文槽位里的令牌，返回 `(令牌, 是否刚换过)`。普通账号（手填、导入的副本）槽位里是什么就用什么；
/// 跟随 GitHub CLI 登录的账号到了该核对的时候先向 gh 核对。
pub async fn fresh_plain(
    store: &AccountStore,
    key: &str,
    force: bool,
) -> ForgeResult<(String, bool)> {
    let cached = store.token(key)?;
    let Ok(account) = store.find(key) else {
        return Ok((cached, false));
    };
    if account.origin != ForgeAccountOrigin::GhReference {
        return Ok((cached, false));
    }
    let entry = store.entry_name(key);
    if !force && !check_due(&entry) {
        return Ok((cached, false));
    }
    let lock = lock_for(&entry);
    let _guard = lock.lock().await;
    // 等锁期间别的调用可能已经核对过、换过令牌：重读一次。
    let current = store.token(key)?;
    if current != cached {
        return Ok((current, true));
    }
    if !force && !check_due(&entry) {
        return Ok((current, false));
    }
    let (login, run_error) = match CliHost::parse(&account.host, account.allow_insecure_http) {
        Ok(host) => {
            let (result, run_error) = gh_import::read_token_traced(&host).await;
            (classify(result), run_error)
        }
        Err(_) => (GhLogin::Unavailable, None),
    };
    mark_checked(&entry);
    health::record(&entry, health::issue_of(&login, run_error));
    reconcile(store, &account, current, login).await
}
