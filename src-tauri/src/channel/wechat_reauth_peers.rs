//! 微信重新扫码时会话名单怎么变：补上新扫码人；换号（用户选「替换」）时收回原扫码人
//! 当初因扫码被自动加进名单的那一条（Q357）。
//!
//! 只收回来源为 [`PeerOrigin::AutoScan`] 的条目：用户手工加的、入站放行的、以及没有来源
//! 字段的旧条目都保留——宁可不删，也不能误删。
//!
//! [`PeerOrigin::AutoScan`]: super::config::PeerOrigin::AutoScan
use super::config::{ChannelConfig, ConnectorAccountConfig, ConnectorProvider, PeerBinding};
use sha2::{Digest, Sha256};

/// 日志里账号 id 摘要的长度：够区分本机几张卡片，又还原不出原值。
const ACCOUNT_DIGEST_HEX_CHARS: usize = 12;

/// 原账号换凭据后的配置：只补扫码人进名单、重新启用、没有模型时补上模型。
/// 账号不存在（或不是微信账号）时返回 `None`。
pub(super) fn reauthorized_config(
    config: &ChannelConfig,
    account_id: &str,
    scanner: &str,
    model_key: Option<String>,
) -> Option<ChannelConfig> {
    let mut next = config.clone();
    let existing = wechat_account_mut(&mut next, account_id)?;
    let listed = existing
        .outbound_peer_allowlist
        .iter()
        .any(|peer| peer.peer_id == scanner);
    if !scanner.is_empty() && !listed {
        existing
            .outbound_peer_allowlist
            .push(PeerBinding::auto_scanned(scanner.to_owned()));
    }
    if existing.model().is_none() {
        existing.model_key = model_key;
    }
    existing.enabled = true;
    next.enabled = true;
    Some(next)
}

/// 换号后收回原扫码人自动加入的名单条目，返回移除条数。
///
/// - `previous_scanner`：旧凭据里记下的扫码人；没记（老版本存的）时传 `None`，什么都不删。
/// - 同一个人重新扫码（`previous_scanner == scanner`）不删。
/// - 只删 `origin == auto_scan` 且 `peer_id` 等于原扫码人的条目。
pub(super) fn drop_replaced_scanner(
    config: &mut ChannelConfig,
    account_id: &str,
    previous_scanner: Option<&str>,
    scanner: &str,
) -> usize {
    let Some(previous) = previous_scanner.filter(|id| !id.is_empty()) else {
        return 0;
    };
    if previous == scanner {
        return 0;
    }
    let Some(account) = wechat_account_mut(config, account_id) else {
        return 0;
    };
    let before = account.outbound_peer_allowlist.len();
    account
        .outbound_peer_allowlist
        .retain(|peer| !(peer.peer_id == previous && peer.is_auto_scanned()));
    before - account.outbound_peer_allowlist.len()
}

/// 原位替换的选项。
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct ReplaceMode {
    /// 用户在「扫码人换了」的询问里选了替换：收回原扫码人自动加入的名单条目。
    /// 建号入口（含选「新增」）与同一个人重扫都是 `false`。
    pub drop_previous_scanner: bool,
}

/// 扫码人是否换了一个微信号。依据旧凭据里记下的扫码人（`known_scanner`）；旧凭据没记
/// （老版本存的）时，看原账号的会话名单里有没有这个人。服务端没给扫码人时无从判断，按
/// "没换"处理。
pub(super) fn identity_changed_from(
    known_scanner: Option<String>,
    existing: &ConnectorAccountConfig,
    scanner: &str,
) -> bool {
    if scanner.is_empty() {
        return false;
    }
    if let Some(known) = known_scanner {
        return known != scanner;
    }
    let peers = &existing.outbound_peer_allowlist;
    !peers.is_empty() && !peers.iter().any(|peer| peer.peer_id == scanner)
}

/// 账号 id 的短摘要，只用于日志。
pub(super) fn account_digest(account_id: &str) -> String {
    let digest = Sha256::digest(account_id.as_bytes());
    format!("{digest:x}")
        .chars()
        .take(ACCOUNT_DIGEST_HEX_CHARS)
        .collect()
}

fn wechat_account_mut<'a>(
    config: &'a mut ChannelConfig,
    account_id: &str,
) -> Option<&'a mut ConnectorAccountConfig> {
    config.accounts.iter_mut().find(|account| {
        account.provider == ConnectorProvider::Wechat && account.account_id == account_id
    })
}

#[cfg(test)]
#[path = "wechat_reauth_peers_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "wechat_reauth_peers_edit_tests.rs"]
mod edit_tests;
