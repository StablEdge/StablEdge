//! 密钥类卡片在手机上填写（docs/手机随行配对方案.md §6.22）：宿主内存里的卡片登记表与一次性锁。
//!
//! 桌面前端在卡片出现时登记（`mobile_secret_arm`），宿主生成一次性 `card_token`，把不含值的表单
//! 推给声明了 `secret_input` 的会话。卡的状态只能 `Open → Desktop | Phone → Used`（写入失败时
//! 退回 `Open`）：桌面卡片保存或拒绝、手机拒绝、手机提交都要先抢到这把锁，所以同一张卡只会被
//! 答一次。卡片参数只取登记时的值，手机改不了写到哪里。登记表只在内存里，应用重启即清空。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

use super::auth;
pub use super::secret_input_card::{CardKind, MobileSecretCard, MobileSecretClaim};
use super::token::constant_time_eq;
use crate::state::AccountScopeToken;

/// `card_token` 的随机字节数。
pub const CARD_TOKEN_BYTES: usize = 16;
/// 写入前对截止时间留的余量：快到点的卡不再写，免得值写进去了、卡却已超时。
pub const EXPIRY_MARGIN_MS: i64 = 2_000;
/// 同时登记的卡片上限；正常一屏只有几张，超出说明前端没有及时撤销。
pub const MAX_ARMED_CARDS: usize = 64;

/// 回给手机的错误码（`ack.code`）；`need_*` / `busy` / `bad_request` 与前端桥同名。
pub mod code {
    pub const UNSUPPORTED: &str = "secret_input_unsupported";
    pub const CARD_INVALID: &str = "secret_card_invalid";
    pub const ALREADY_RESOLVED: &str = "need_already_resolved";
    pub const EXPIRED: &str = "need_expired";
    pub const BUSY: &str = "busy";
    pub const FIELDS_INVALID: &str = "secret_fields_invalid";
    pub const SCOPE_CHANGED: &str = "secret_scope_changed";
    pub const STORE_FAILED: &str = "secret_store_failed";
    pub const BAD_REQUEST: &str = "bad_request";
}

/// `secret.form.closed.reason`。
pub mod close_reason {
    pub const ANSWERED: &str = "answered";
    pub const ANSWERED_ON_PHONE: &str = "answered_on_phone";
    pub const EXPIRED: &str = "expired";
    pub const SCOPE_CHANGED: &str = "scope_changed";
    pub const ALL: [&str; 4] = [ANSWERED, ANSWERED_ON_PHONE, EXPIRED, SCOPE_CHANGED];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CardState {
    Open,
    Desktop,
    Phone,
    Used,
}

#[derive(Debug, Clone)]
pub struct Armed {
    pub card: MobileSecretCard,
    pub token: String,
    pub scope: AccountScopeToken,
    pub state: CardState,
}

#[derive(Default)]
pub struct Registry {
    cards: HashMap<String, Armed>,
    /// device_id → (连接序号, 是否声明了 secret_input)。
    sessions: HashMap<String, (u64, bool)>,
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

pub fn registry() -> MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner())
}

/// 本机这一端（图形版卡片 `mobile_secret_claim`、终端 TUI 的密钥卡）保存 / 拒绝前抢锁，
/// 抢到 `Claimed` 才能答；`Phone` 表示手机已在答或已答完。两种宿主都编。
pub(crate) fn claim(need_id: &str) -> MobileSecretClaim {
    registry().claim_desktop(need_id)
}

/// `settle` 收到不在 [`close_reason::ALL`] 里的原因；登记表不动。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct UnknownCloseReason;

/// 本机这一端答完卡后了结：`reason = None` 表示处理失败、把本端抢的锁放回；否则卡移出登记表，
/// 并按需推 `secret.form.closed` 让手机收起表单。两种宿主都编。
pub(crate) fn settle(need_id: &str, reason: Option<&str>) -> Result<(), UnknownCloseReason> {
    if reason.is_some_and(|reason| !close_reason::ALL.contains(&reason)) {
        return Err(UnknownCloseReason);
    }
    let notify = registry().settle(need_id, reason);
    if let (true, Some(reason)) = (notify, reason) {
        super::secret_input_flow::push_closed(need_id, reason);
    }
    Ok(())
}

impl Registry {
    /// 登记一张卡；已登记的同一张卡不重复登记（token 不变），只跟上截止时间（手机切了「此类不限时」）。
    /// 返回新登记的卡，用于推送表单。
    pub fn arm(
        &mut self,
        card: MobileSecretCard,
        scope: AccountScopeToken,
    ) -> Result<Option<Armed>, &'static str> {
        if let Some(armed) = self.cards.get_mut(&card.need_id) {
            armed.card.expires_at = card.expires_at;
            return Ok(None);
        }
        if self.cards.len() >= MAX_ARMED_CARDS {
            return Err("tooManyCards");
        }
        let armed = Armed {
            token: auth::random_b64(CARD_TOKEN_BYTES),
            card,
            scope,
            state: CardState::Open,
        };
        self.cards.insert(armed.card.need_id.clone(), armed.clone());
        Ok(Some(armed))
    }

    /// 桌面卡片保存 / 拒绝前，或手机经 `need.resolve` 拒绝前抢锁。
    pub fn claim_desktop(&mut self, need_id: &str) -> MobileSecretClaim {
        match self.cards.get_mut(need_id) {
            None => MobileSecretClaim::NotArmed,
            Some(armed) => match armed.state {
                CardState::Open | CardState::Desktop => {
                    armed.state = CardState::Desktop;
                    MobileSecretClaim::Claimed
                }
                CardState::Phone | CardState::Used => MobileSecretClaim::Phone,
            },
        }
    }

    /// `reason = None`：桌面处理失败，把锁放回（只放回桌面自己抢的）。
    /// `Some(reason)`：卡已了结，移出登记表；返回是否要推 `secret.form.closed`（由手机写入的卡
    /// 在写入成功时已推过，不再重复）。
    pub fn settle(&mut self, need_id: &str, reason: Option<&str>) -> bool {
        if reason.is_none() {
            if let Some(armed) = self.cards.get_mut(need_id) {
                if armed.state == CardState::Desktop {
                    armed.state = CardState::Open;
                }
            }
            return false;
        }
        self.cards
            .remove(need_id)
            .is_some_and(|armed| armed.state != CardState::Used)
    }

    /// 手机提交：核对 token、状态与截止时间，通过就把卡锁给手机并返回登记内容。
    pub fn begin_phone(
        &mut self,
        need_id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<Armed, &'static str> {
        let armed = self.cards.get_mut(need_id).ok_or(code::CARD_INVALID)?;
        if !constant_time_eq(armed.token.as_bytes(), token.as_bytes()) {
            return Err(code::CARD_INVALID);
        }
        match armed.state {
            CardState::Used => return Err(code::ALREADY_RESOLVED),
            CardState::Desktop | CardState::Phone => return Err(code::BUSY),
            CardState::Open => {}
        }
        let expired = armed
            .card
            .expires_at
            .is_some_and(|deadline| now_ms + EXPIRY_MARGIN_MS >= deadline);
        if expired {
            return Err(code::EXPIRED);
        }
        armed.state = CardState::Phone;
        Ok(armed.clone())
    }

    /// 手机写入结束：成功即作废（再提交一律已处理），失败放回待答、token 不变。
    pub fn finish_phone(&mut self, need_id: &str, ok: bool) {
        if let Some(armed) = self.cards.get_mut(need_id) {
            if armed.state == CardState::Phone {
                armed.state = if ok { CardState::Used } else { CardState::Open };
            }
        }
    }

    /// 仍可填写的卡，重连后补推用。
    pub fn open_cards(&self) -> Vec<Armed> {
        self.cards
            .values()
            .filter(|armed| armed.state != CardState::Used)
            .cloned()
            .collect()
    }

    pub fn session_opened(&mut self, device_id: &str, conn_id: u64, secret_input: bool) {
        self.sessions
            .insert(device_id.to_owned(), (conn_id, secret_input));
    }

    /// 只清掉自己这条连接登记的能力（同一台手机重连时新连接已经覆盖）。
    pub fn session_closed(&mut self, device_id: &str, conn_id: u64) {
        if self
            .sessions
            .get(device_id)
            .is_some_and(|(id, _)| *id == conn_id)
        {
            self.sessions.remove(device_id);
        }
    }

    pub fn capable(&self, device_id: &str) -> bool {
        self.sessions.get(device_id).is_some_and(|(_, cap)| *cap)
    }

    pub fn capable_devices(&self) -> Vec<String> {
        self.sessions
            .iter()
            .filter(|(_, (_, cap))| *cap)
            .map(|(id, _)| id.clone())
            .collect()
    }

    #[cfg(test)]
    pub fn state_of(&self, need_id: &str) -> Option<CardState> {
        self.cards.get(need_id).map(|armed| armed.state)
    }
}

#[cfg(test)]
#[path = "secret_input_flow_tests.rs"]
mod flow_tests;
#[cfg(test)]
#[path = "secret_input_tests.rs"]
mod tests;
