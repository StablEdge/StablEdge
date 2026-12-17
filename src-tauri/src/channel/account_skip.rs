//! 启动连接器时没带上的账号，以及没带上的原因（远端控制页 UI 稿 v4）。
//!
//! 启动帧只带「已启用且读得到凭据」的账号，其余账号以前只留一行日志，界面上看不出来：
//! 卡片照样标绿色「已启用」，状态条却写「已停止」。这里把每次拼启动帧时跳过的账号和原因
//! 记下来，连接器进程没能起来时再给带上的账号补记「启动失败」，经
//! [`super::account_inbound::visible_while`] 与按账号的收消息状态一起交给
//! `channel_account_inbound_status`，结构仍是 `AccountInboundStatus`，原因放在 `error_code`。
//!
//! 和收消息账本一样只影响展示，不参与任何放行判断；每次拼启动帧整份替换，不会留下陈旧条目。
use super::account_inbound::AccountInboundStatus;
use super::codes::{
    CHANNEL_ACCOUNT_CREDENTIAL_MISSING, CHANNEL_ACCOUNT_NEEDS_REAUTH, CHANNEL_ACCOUNT_START_FAILED,
};
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, CredentialState,
};
use crate::state::AccountScopeSnapshot;
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// 账号这次没跑起来的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SkipReason {
    /// 钥匙串里没有凭据。
    CredentialMissing,
    /// 凭据登记表标为 `needs_reauth`，或钥匙串读取出错：要重新录入 / 重新扫码。
    NeedsReauth,
    /// 已带进启动帧，但连接器进程没能起来。
    StartFailed,
}

impl SkipReason {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::CredentialMissing => CHANNEL_ACCOUNT_CREDENTIAL_MISSING,
            Self::NeedsReauth => CHANNEL_ACCOUNT_NEEDS_REAUTH,
            Self::StartFailed => CHANNEL_ACCOUNT_START_FAILED,
        }
    }
}

/// 键为 `(provider, account_id)`：account_id 在不同渠道之间可能重名。
#[derive(Default)]
pub(super) struct SkipLedger {
    entries: BTreeMap<(String, String), SkipReason>,
}

impl SkipLedger {
    /// 拼完一次启动帧后整份替换：上一次跳过、这次已经带上的账号不能还挂着旧原因。
    fn replace(&mut self, skipped: Vec<(String, String, SkipReason)>) {
        self.entries = skipped
            .into_iter()
            .map(|(provider, account_id, reason)| ((provider, account_id), reason))
            .collect();
    }

    /// 连接器没起来：带进启动帧的账号一律记为启动失败（已有更具体原因的不覆盖）。
    fn mark_start_failed(&mut self, included: Vec<(String, String)>) {
        for key in included {
            self.entries.entry(key).or_insert(SkipReason::StartFailed);
        }
    }

    fn snapshot(&self) -> Vec<AccountInboundStatus> {
        self.entries
            .iter()
            .map(|((provider, account_id), reason)| AccountInboundStatus {
                provider: provider.clone(),
                account_id: account_id.clone(),
                error_code: reason.code().to_owned(),
            })
            .collect()
    }
}

static LEDGER: Mutex<SkipLedger> = Mutex::new(SkipLedger {
    entries: BTreeMap::new(),
});

fn ledger() -> MutexGuard<'static, SkipLedger> {
    // 只影响展示：某次持锁 panic 不该让之后的启动跟着 panic。
    LEDGER.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn replace(skipped: Vec<(String, String, SkipReason)>) {
    ledger().replace(skipped);
}

pub(super) fn mark_start_failed(included: Vec<(String, String)>) {
    ledger().mark_start_failed(included);
}

/// 总开关关掉后不再有「这次没跑起来」可言。
pub(super) fn clear() {
    ledger().replace(Vec::new());
}

pub(super) fn snapshot() -> Vec<AccountInboundStatus> {
    ledger().snapshot()
}

/// 钥匙串里读不到凭据时，分清是「从没录过」还是「录过但当前身份读不到了」。
///
/// 必须在 `load_scoped_channel_secret`（含旧键回退与迁移）返回 `None` **之后**调用：回退能读到的
/// 账号根本不会走到这里，回退成功时登记表里此前误标的 `needs_reauth` 也已被改写。
/// 只读凭据登记表给出的结论（`needs_reauth`），不自己去猜旧键；登记表本身读不了时按缺少凭据算，
/// 两种情况的处理按钮相同，只是提示文案不同。
pub(super) fn missing_reason(
    scope: &AccountScopeSnapshot,
    provider: &str,
    account_id: &str,
) -> SkipReason {
    let registered = CredentialRegistry::for_scope(scope).and_then(|registry| {
        let locator =
            CredentialLocator::for_scope(scope, CredentialKind::Channel, provider, account_id)?;
        registry.find(&locator)
    });
    match registered {
        Ok(Some(row)) => reason_for_state(row.state),
        _ => SkipReason::CredentialMissing,
    }
}

fn reason_for_state(state: CredentialState) -> SkipReason {
    match state {
        CredentialState::NeedsReauth => SkipReason::NeedsReauth,
        CredentialState::Active | CredentialState::DeletePending => SkipReason::CredentialMissing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(provider: &str, account_id: &str) -> (String, String) {
        (provider.to_owned(), account_id.to_owned())
    }

    fn skip(provider: &str, account_id: &str, reason: SkipReason) -> (String, String, SkipReason) {
        (provider.to_owned(), account_id.to_owned(), reason)
    }

    fn codes(ledger: &SkipLedger) -> Vec<(String, String)> {
        ledger
            .snapshot()
            .into_iter()
            .map(|entry| (entry.account_id, entry.error_code))
            .collect()
    }

    #[test]
    fn each_reason_maps_to_its_own_code() {
        assert_eq!(
            SkipReason::CredentialMissing.code(),
            "CHANNEL_ACCOUNT_CREDENTIAL_MISSING"
        );
        assert_eq!(
            SkipReason::NeedsReauth.code(),
            "CHANNEL_ACCOUNT_NEEDS_REAUTH"
        );
        assert_eq!(
            SkipReason::StartFailed.code(),
            "CHANNEL_ACCOUNT_START_FAILED"
        );
    }

    #[test]
    fn only_a_needs_reauth_registration_asks_for_reauthorization() {
        assert_eq!(
            reason_for_state(CredentialState::NeedsReauth),
            SkipReason::NeedsReauth
        );
        assert_eq!(
            reason_for_state(CredentialState::Active),
            SkipReason::CredentialMissing
        );
        assert_eq!(
            reason_for_state(CredentialState::DeletePending),
            SkipReason::CredentialMissing
        );
    }

    #[test]
    fn a_new_start_replaces_the_previous_skip_list() {
        let mut ledger = SkipLedger::default();
        ledger.replace(vec![
            skip("lark", "a", SkipReason::CredentialMissing),
            skip("wechat", "b", SkipReason::NeedsReauth),
        ]);
        assert_eq!(
            codes(&ledger),
            vec![
                ("a".into(), "CHANNEL_ACCOUNT_CREDENTIAL_MISSING".into()),
                ("b".into(), "CHANNEL_ACCOUNT_NEEDS_REAUTH".into()),
            ]
        );
        // 补上凭据后再启动：a 已带进启动帧，不能还挂着「缺少凭据」。
        ledger.replace(vec![skip("wechat", "b", SkipReason::NeedsReauth)]);
        assert_eq!(
            codes(&ledger),
            vec![("b".into(), "CHANNEL_ACCOUNT_NEEDS_REAUTH".into())]
        );
    }

    #[test]
    fn a_failed_start_marks_included_accounts_without_hiding_skip_reasons() {
        let mut ledger = SkipLedger::default();
        ledger.replace(vec![skip("lark", "a", SkipReason::CredentialMissing)]);
        ledger.mark_start_failed(vec![key("lark", "a"), key("telegram", "t")]);
        assert_eq!(
            codes(&ledger),
            vec![
                ("a".into(), "CHANNEL_ACCOUNT_CREDENTIAL_MISSING".into()),
                ("t".into(), "CHANNEL_ACCOUNT_START_FAILED".into()),
            ]
        );
        ledger.replace(Vec::new());
        assert!(ledger.snapshot().is_empty());
    }

    #[test]
    fn same_account_id_under_different_providers_is_kept_apart() {
        let mut ledger = SkipLedger::default();
        ledger.replace(vec![
            skip("lark", "bot", SkipReason::CredentialMissing),
            skip("telegram", "bot", SkipReason::NeedsReauth),
        ]);
        let providers: Vec<_> = ledger
            .snapshot()
            .into_iter()
            .map(|entry| entry.provider)
            .collect();
        assert_eq!(providers, vec!["lark".to_owned(), "telegram".to_owned()]);
    }
}
