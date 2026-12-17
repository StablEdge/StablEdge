//! 「重置应用」时清掉当前账号的受信设备凭证。
//!
//! `keyring` crate 不能按前缀列举条目，所以只能按已知账号精确删：当前会话的 UB 源站 +
//! user_uuid 定位 token 条目，会话登录名（trim 后原样，区分大小写）定位别名条目。别名只在
//! 仍指向该账号时才删：同一登录名后来被别的账号登录覆盖时不受影响；只差大小写的登录名是
//! 另一个账号的另一条别名，本来就不会被定位到。本账号在其它源站的凭证、用别的登录名
//! （手机号等）写下的别名覆盖不到：别名指向的 token 已删，下次登录按「无凭证」处理。

use super::keys::{alias_key, normalize_login_name, normalize_origin, token_key};
use super::vault::TrustVault;
use crate::security::error::SecurityError;

/// 重置时能确定的当前账号。
pub struct PurgeAccount<'a> {
    /// 会话的 base URL（`{origin}/api/v1`），凭证按它的源站隔离。
    pub base_url: &'a str,
    pub user_uuid: &'a str,
    /// 会话里的登录名（UB 返回的 username）。
    pub login_name: Option<&'a str>,
}

/// 删除该账号在会话源站下的 token 与别名条目，返回实际删除的条目数。
///
/// 与登录路径不同，这里 keyring 失败要上抛：重置承诺「凭证已清」，不能静默留下。
/// 源站无法解析或账号为空时什么都不删（登录时同样不会写入这种条目）。
pub fn purge_account(
    vault: &dyn TrustVault,
    account: &PurgeAccount<'_>,
) -> Result<usize, SecurityError> {
    let user_uuid = account.user_uuid.trim();
    let Some(origin) = normalize_origin(account.base_url) else {
        return Ok(0);
    };
    if user_uuid.is_empty() {
        return Ok(0);
    }
    let mut removed = 0;
    let token = token_key(&origin, user_uuid);
    if vault.get(&token)?.is_some() {
        vault.remove(&token)?;
        removed += 1;
    }
    if let Some(name) = account.login_name.and_then(normalize_login_name) {
        let alias = alias_key(&origin, &name);
        let points_here = vault
            .get(&alias)?
            .is_some_and(|target| target.trim() == user_uuid);
        if points_here {
            vault.remove(&alias)?;
            removed += 1;
        }
    }
    tracing::info!(removed, "device trust: credentials purged for reset");
    Ok(removed)
}
