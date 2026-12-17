//! 按账号的收消息状态：哪个账号的入站连接没建立起来（Q148）。
//!
//! 连接器的 `status` 帧原本只描述整个进程；飞书改成每个账号一个收消息子进程后，某一个账号
//! 掉线不该把整张设置页染成"降级"，用户也需要知道是**哪个**账号。所以这类状态帧额外带
//! `provider` / `account_id`，宿主在这里按账号记账、记日志，并经
//! `channel_account_inbound_status` 交给设置页的账号卡片。
//!
//! T-0452 起，所有渠道能定位到账号的降级（收消息循环断开、凭据被拒、微信 token 过期、代理
//! URL 无效）都带账号上报，按渠道不分彼此地记进这里。仍不带账号的只剩进程级故障和飞书
//! 取机器人身份失败（`CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED`）：后者不是收消息连接，而账本
//! 一个账号只记一个码，若带账号，身份恢复时的 healthy 会把收消息侧的码一起清掉。
//!
//! 帧来自不可信的一侧：字段长度与条目数都有上限。账本用于展示，也用于补拉按账号判断连通
//! （[`degraded`]：账号在账本里就不给它发补拉）；不参与任何入站 / 出站的放行判断。
//!
//! 账本是进程级的 [`LEDGER`]，而不是 `lifecycle::Runtime` 的字段：宿主只有一个连接器，放在这里
//! 让 `lifecycle.rs` 只需要两处调用点（启动时 [`reset`]、收到 status 帧时 [`apply_status`]）。
//! 连接器停掉或掉线后的陈旧条目由命令层按进程状态过滤（[`visible_while`]），下次启动再清空。
use super::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use super::lifecycle_status::{frame_error_code, status};
use serde::Serialize;
use specta::Type;
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

const FIELD_PROVIDER: &str = "provider";
const FIELD_ACCOUNT_ID: &str = "account_id";
/// 账号 id / provider slug 的长度上限；超过即视为不可信帧，整帧不按账号处理。
const MAX_SCOPE_FIELD_CHARS: usize = 256;
/// 记账条目上限：配置上限 16 个账号，留一倍余量，防止伪造帧把账本撑大。
const MAX_ENTRIES: usize = 32;
/// 降级帧没带错误码时记这个，保证卡片上仍能显示"没连上"。
const UNKNOWN_ERROR_CODE: &str = "CHANNEL_PROVIDER_INBOUND_UNKNOWN";

/// 一个当前没有收消息连接的账号。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct AccountInboundStatus {
    pub provider: String,
    pub account_id: String,
    pub error_code: String,
}

#[derive(Default)]
pub(super) struct AccountInboundLedger {
    entries: BTreeMap<(String, String), String>,
}

static LEDGER: Mutex<AccountInboundLedger> = Mutex::new(AccountInboundLedger {
    entries: BTreeMap::new(),
});

fn ledger() -> MutexGuard<'static, AccountInboundLedger> {
    // 某次持锁 panic 不该让之后的状态帧与查询全部跟着 panic。
    LEDGER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 连接器（重新）启动时调用：账号状态只对当前这个连接器进程成立。
pub(super) fn reset() {
    ledger().clear();
}

/// 一条 status 帧落到整进程状态上：先按账号记账，再决定整进程状态要不要跟着变。
pub(super) fn apply_status(
    current: &mut ConnectorStatus,
    payload: &serde_json::Value,
    state: ConnectorLifecycleState,
) {
    apply_with(&mut ledger(), current, payload, state);
}

fn apply_with(
    ledger: &mut AccountInboundLedger,
    current: &mut ConnectorStatus,
    payload: &serde_json::Value,
    state: ConnectorLifecycleState,
) {
    // 还有别的账号没连上时，一个账号的恢复不能清掉整进程的降级。
    if ledger.observe(payload, state) == GlobalEffect::Keep {
        return;
    }
    *current = status(
        state,
        current.attempt,
        current.pid.clone(),
        frame_error_code(payload),
        state == ConnectorLifecycleState::Degraded,
    );
}

/// 连接器进程是否活着（healthy / degraded）：只有这时账本才有意义。
pub fn alive(connector: &ConnectorStatus) -> bool {
    matches!(
        connector.state,
        ConnectorLifecycleState::Healthy | ConnectorLifecycleState::Degraded
    )
}

/// 命令层的查询：连接器没活着时不返回陈旧条目。
pub fn visible_while(connector: &ConnectorStatus) -> Vec<AccountInboundStatus> {
    if alive(connector) {
        ledger().snapshot()
    } else {
        Vec::new()
    }
}

/// 补拉的按账号连通判断：这个账号当前是否在降级账本里（收消息连接没建立）。
/// 只回答账本本身；连接器进程活没活着由调用方另看（停掉后账本里可能留着陈旧条目）。
pub fn degraded(provider: &str, account_id: &str) -> bool {
    ledger().contains(provider, account_id)
}

/// 补拉能不能给这个账号发：进程活着（healthy / degraded）且该账号不在降级账本里。
pub fn reachable(connector: &ConnectorStatus, provider: &str, account_id: &str) -> bool {
    alive(connector) && !degraded(provider, account_id)
}

/// 一条按账号的状态帧对整进程状态意味着什么。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum GlobalEffect {
    /// 不是按账号的帧：照旧更新整进程状态。
    NotScoped,
    /// 按账号的降级：整进程也记为降级，设置页「最近错误」仍能看到。
    Degrade,
    /// 按账号的恢复，且已没有任何账号缺入站：可以把整进程的降级清掉。
    Recover,
    /// 按账号的恢复，但还有别的账号没连上：整进程状态保持不动。
    Keep,
}

impl AccountInboundLedger {
    /// 记一条状态帧并留日志。只记账号 id、provider 与错误码，不碰任何凭据。
    pub(super) fn observe(
        &mut self,
        payload: &serde_json::Value,
        state: ConnectorLifecycleState,
    ) -> GlobalEffect {
        let Some((provider, account_id)) = scope(payload) else {
            if state == ConnectorLifecycleState::Degraded {
                tracing::warn!(
                    error_code = frame_error_code(payload)
                        .as_deref()
                        .unwrap_or(UNKNOWN_ERROR_CODE),
                    "connector reported degraded"
                );
            }
            return GlobalEffect::NotScoped;
        };
        match state {
            ConnectorLifecycleState::Degraded => {
                let code =
                    frame_error_code(payload).unwrap_or_else(|| UNKNOWN_ERROR_CODE.to_owned());
                tracing::warn!(
                    error_code = code.as_str(),
                    provider = provider.as_str(),
                    account_id = account_id.as_str(),
                    "channel account inbound degraded"
                );
                let key = (provider, account_id);
                if self.entries.len() < MAX_ENTRIES || self.entries.contains_key(&key) {
                    self.entries.insert(key, code);
                }
                GlobalEffect::Degrade
            }
            _ => {
                tracing::info!(
                    provider = provider.as_str(),
                    account_id = account_id.as_str(),
                    "channel account inbound connected"
                );
                self.entries.remove(&(provider, account_id));
                if self.entries.is_empty() {
                    GlobalEffect::Recover
                } else {
                    GlobalEffect::Keep
                }
            }
        }
    }

    fn contains(&self, provider: &str, account_id: &str) -> bool {
        self.entries
            .contains_key(&(provider.to_owned(), account_id.to_owned()))
    }

    fn snapshot(&self) -> Vec<AccountInboundStatus> {
        self.entries
            .iter()
            .map(
                |((provider, account_id), error_code)| AccountInboundStatus {
                    provider: provider.clone(),
                    account_id: account_id.clone(),
                    error_code: error_code.clone(),
                },
            )
            .collect()
    }

    fn clear(&mut self) {
        self.entries.clear();
    }
}

fn scope(payload: &serde_json::Value) -> Option<(String, String)> {
    let field = |name: &str| {
        payload
            .get(name)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.is_empty() && value.chars().count() <= MAX_SCOPE_FIELD_CHARS)
            .map(str::to_owned)
    };
    Some((field(FIELD_PROVIDER)?, field(FIELD_ACCOUNT_ID)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DEGRADED: ConnectorLifecycleState = ConnectorLifecycleState::Degraded;
    const HEALTHY: ConnectorLifecycleState = ConnectorLifecycleState::Healthy;

    fn account(id: &str, code: Option<&str>) -> serde_json::Value {
        let mut payload = json!({"state": "degraded", "provider": "lark", "account_id": id});
        if let Some(code) = code {
            payload["error_code"] = json!(code);
        }
        payload
    }

    #[test]
    fn only_the_failing_account_is_recorded() {
        let mut ledger = AccountInboundLedger::default();
        let effect = ledger.observe(
            &account("app-a", Some("CHANNEL_PROVIDER_LARK_CONNECT_FAILED")),
            DEGRADED,
        );
        assert_eq!(effect, GlobalEffect::Degrade);
        assert_eq!(
            ledger.snapshot(),
            vec![AccountInboundStatus {
                provider: "lark".into(),
                account_id: "app-a".into(),
                error_code: "CHANNEL_PROVIDER_LARK_CONNECT_FAILED".into(),
            }]
        );
    }

    #[test]
    fn recovery_clears_the_process_only_when_no_account_is_left() {
        let mut ledger = AccountInboundLedger::default();
        ledger.observe(&account("app-a", Some("X")), DEGRADED);
        ledger.observe(&account("app-b", None), DEGRADED);
        assert_eq!(ledger.snapshot()[1].error_code, UNKNOWN_ERROR_CODE);
        assert_eq!(
            ledger.observe(&account("app-a", None), HEALTHY),
            GlobalEffect::Keep
        );
        assert_eq!(
            ledger.observe(&account("app-b", None), HEALTHY),
            GlobalEffect::Recover
        );
        assert!(ledger.snapshot().is_empty());
    }

    #[test]
    fn unscoped_or_oversized_frames_are_not_booked_per_account() {
        let mut ledger = AccountInboundLedger::default();
        let plain = json!({"state": "degraded", "error_code": "X"});
        assert_eq!(ledger.observe(&plain, DEGRADED), GlobalEffect::NotScoped);
        let long = "a".repeat(MAX_SCOPE_FIELD_CHARS + 1);
        assert_eq!(
            ledger.observe(&account(&long, Some("X")), DEGRADED),
            GlobalEffect::NotScoped
        );
        assert!(ledger.snapshot().is_empty());
    }

    #[test]
    fn one_account_recovering_does_not_clear_another_accounts_degradation() {
        let mut ledger = AccountInboundLedger::default();
        let mut current = status(ConnectorLifecycleState::Healthy, 0, None, None, false);
        apply_with(
            &mut ledger,
            &mut current,
            &account("app-a", Some("A")),
            DEGRADED,
        );
        apply_with(
            &mut ledger,
            &mut current,
            &account("app-b", Some("B")),
            DEGRADED,
        );
        apply_with(&mut ledger, &mut current, &account("app-a", None), HEALTHY);
        let down: Vec<_> = ledger
            .snapshot()
            .into_iter()
            .map(|e| e.account_id)
            .collect();
        assert_eq!(down, vec!["app-b".to_owned()]);
        assert_eq!(current.state, ConnectorLifecycleState::Degraded);
        apply_with(&mut ledger, &mut current, &account("app-b", None), HEALTHY);
        assert_eq!(current.state, ConnectorLifecycleState::Healthy);
        // 未带账号的帧照旧直接落到整进程状态。
        let plain = json!({"state": "degraded", "error_code": "X"});
        apply_with(&mut ledger, &mut current, &plain, DEGRADED);
        assert_eq!(current.error_code.as_deref(), Some("X"));
    }

    #[test]
    fn the_per_account_query_sees_only_the_degraded_account() {
        let mut ledger = AccountInboundLedger::default();
        ledger.observe(&account("app-a", Some("X")), DEGRADED);
        assert!(ledger.contains("lark", "app-a"));
        assert!(!ledger.contains("lark", "app-b"));
        assert!(!ledger.contains("slack", "app-a"));
        ledger.observe(&account("app-a", None), HEALTHY);
        assert!(!ledger.contains("lark", "app-a"));
        let stopped = status(ConnectorLifecycleState::Stopped, 0, None, None, false);
        assert!(!reachable(&stopped, "lark", "app-never-seen"), "进程没活着");
    }

    #[test]
    fn the_ledger_is_hidden_while_the_connector_is_not_running() {
        let stopped = status(ConnectorLifecycleState::Stopped, 0, None, None, false);
        assert!(visible_while(&stopped).is_empty());
    }

    /// T-0452 回归：微信等非飞书渠道的带账号降级帧同样按账号记账，卡片能拿到原因码。
    #[test]
    fn a_scoped_wechat_token_stale_frame_is_booked_on_that_account() {
        const WECHAT: &str = "wechat";
        const BOT: &str = "bot-1";
        const TOKEN_STALE: &str = "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE";
        let mut ledger = AccountInboundLedger::default();
        let mut current = status(ConnectorLifecycleState::Healthy, 0, None, None, false);
        let frame = json!({
            "state": "degraded",
            FIELD_PROVIDER: WECHAT,
            FIELD_ACCOUNT_ID: BOT,
            "error_code": TOKEN_STALE,
        });
        apply_with(&mut ledger, &mut current, &frame, DEGRADED);
        assert_eq!(
            ledger.snapshot(),
            vec![AccountInboundStatus {
                provider: WECHAT.into(),
                account_id: BOT.into(),
                error_code: TOKEN_STALE.into(),
            }]
        );
        assert_eq!(current.state, ConnectorLifecycleState::Degraded);
        assert_eq!(current.error_code.as_deref(), Some(TOKEN_STALE));
        // 同一账号的带账号 healthy 清掉它，整进程随之恢复。
        let healthy = json!({"state": "healthy", FIELD_PROVIDER: WECHAT, FIELD_ACCOUNT_ID: BOT});
        apply_with(&mut ledger, &mut current, &healthy, HEALTHY);
        assert!(ledger.snapshot().is_empty());
        assert_eq!(current.state, ConnectorLifecycleState::Healthy);
    }

    /// 不带账号的降级帧（进程级、飞书身份）照旧是 NotScoped，不进账本，只落整进程状态。
    #[test]
    fn an_unscoped_degraded_frame_stays_process_wide() {
        let mut ledger = AccountInboundLedger::default();
        let mut current = status(ConnectorLifecycleState::Healthy, 0, None, None, false);
        let plain =
            json!({"state": "degraded", "error_code": "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"});
        assert_eq!(ledger.observe(&plain, DEGRADED), GlobalEffect::NotScoped);
        apply_with(&mut ledger, &mut current, &plain, DEGRADED);
        assert!(ledger.snapshot().is_empty());
        assert_eq!(current.state, ConnectorLifecycleState::Degraded);
    }

    /// 飞书身份类状态不带账号：同一账号已记的收消息码（CONNECT_FAILED）不能被它的降级 / 恢复
    /// 清掉，补拉的 reachable 判断也不受影响。
    #[test]
    fn lark_identity_status_never_clears_the_inbound_entry() {
        const LARK: &str = "lark";
        const APP: &str = "app-a";
        const CONNECT_FAILED: &str = "CHANNEL_PROVIDER_LARK_CONNECT_FAILED";
        const BOT_INFO_FAILED: &str = "CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED";
        let mut ledger = AccountInboundLedger::default();
        let mut current = status(ConnectorLifecycleState::Healthy, 0, None, None, false);
        apply_with(
            &mut ledger,
            &mut current,
            &account(APP, Some(CONNECT_FAILED)),
            DEGRADED,
        );
        let identity_down = json!({"state": "degraded", "error_code": BOT_INFO_FAILED});
        let identity_up = json!({"state": "healthy"});
        for (frame, state) in [(identity_down, DEGRADED), (identity_up, HEALTHY)] {
            apply_with(&mut ledger, &mut current, &frame, state);
            assert!(ledger.contains(LARK, APP), "收消息侧的条目被清掉了");
            assert_eq!(ledger.snapshot()[0].error_code, CONNECT_FAILED);
            // reachable = 进程活着 且 账号不在账本（即 `contains` 为假）：账号仍在账本里，
            // 补拉照旧不发；身份帧也没把整进程弄死。
            assert!(alive(&current));
            assert!(ledger.contains(LARK, APP));
        }
    }

    #[test]
    fn a_flood_of_forged_accounts_cannot_grow_the_ledger_without_bound() {
        let mut ledger = AccountInboundLedger::default();
        for index in 0..MAX_ENTRIES * 2 {
            ledger.observe(&account(&format!("app-{index}"), Some("X")), DEGRADED);
        }
        assert_eq!(ledger.snapshot().len(), MAX_ENTRIES);
        ledger.clear();
        assert!(ledger.snapshot().is_empty());
    }
}
