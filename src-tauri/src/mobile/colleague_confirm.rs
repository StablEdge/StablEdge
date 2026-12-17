//! 同事卡（转发确认 / 派待办确认）在手机上确认（同事三线接口 §6）：宿主内存里的卡片登记表与一次性锁。
//!
//! 照密钥卡 `secret_input.rs` 写的一份（0.4.5 之后合成按 kind 注册的通用处理器）。前端在卡片出现时
//! 登记（`mobile_colleague_arm`），宿主生成一次性 `card_token`，把表单推给声明了 `colleague_confirm`
//! 的会话。卡的状态只有 `Open → Desktop | Phone`：桌面卡片发送 / 取消、手机取消、手机确认都要先抢到
//! 这把锁。和密钥卡不同，手机确认后由前端走桌面同一条发送链路，结果经 `mobile_colleague_settle`
//! 回来：成功即移出登记表（token 随之作废），失败放回待确认。登记表只在内存里，应用重启即清空。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

use super::auth;
pub use super::colleague_confirm_card::{
    MobileColleagueCard, MobileColleagueClaim, MobileColleagueKind, NOTE_MAX_CHARS,
};
use super::token::constant_time_eq;
use crate::state::AccountScopeToken;

/// `card_token` 的随机字节数。
pub const CARD_TOKEN_BYTES: usize = 16;
/// 对截止时间留的余量：快到点的卡不再从手机发。
pub const EXPIRY_MARGIN_MS: i64 = 2_000;
/// 同时登记的卡片上限；正常一屏只有几张，超出说明前端没有及时撤销。
pub const MAX_ARMED_CARDS: usize = 64;

/// 回给手机的错误码（`ack.code`）；`need_*` / `busy` / `bad_request` 与前端桥同名。
pub mod code {
    pub const UNSUPPORTED: &str = "colleague_confirm_unsupported";
    pub const CARD_INVALID: &str = "colleague_card_invalid";
    pub const RECIPIENTS_UNRESOLVED: &str = "colleague_recipients_unresolved";
    pub const SEND_FAILED: &str = "colleague_send_failed";
    pub const ALREADY_RESOLVED: &str = "need_already_resolved";
    pub const EXPIRED: &str = "need_expired";
    pub const BUSY: &str = "busy";
    pub const DESKTOP_UNAVAILABLE: &str = "desktop_unavailable";
    pub const BAD_REQUEST: &str = "bad_request";
}

/// `colleague.form.closed.reason`（与密钥卡 `secret.form.closed.reason` 同一组值）。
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
}

/// 手机发来的那一帧：前端执行完再按它回执。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhoneSubmit {
    pub device_id: String,
    pub frame_id: String,
}

#[derive(Debug, Clone)]
pub struct Armed {
    pub card: MobileColleagueCard,
    pub token: String,
    pub scope: AccountScopeToken,
    pub state: CardState,
    pub phone: Option<PhoneSubmit>,
}

/// 上行 `colleague.submit` 的字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Submit {
    pub need_id: String,
    pub token: String,
    pub action: String,
    pub note: Option<String>,
}

impl Submit {
    pub fn parse(body: &serde_json::Value) -> Result<Self, &'static str> {
        let text = |key: &str| {
            body.get(key)
                .and_then(serde_json::Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .ok_or(code::BAD_REQUEST)
        };
        let note = match body.get("note") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(note)) => Some(note.clone()),
            Some(_) => return Err(code::BAD_REQUEST),
        };
        if note
            .as_deref()
            .is_some_and(|note| note.chars().count() > NOTE_MAX_CHARS)
        {
            return Err(code::BAD_REQUEST);
        }
        Ok(Self {
            need_id: text("need_id")?,
            token: text("card_token")?,
            action: text("action")?,
            note,
        })
    }
}

/// 了结一张卡后宿主要做的事。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Settled {
    /// 让其余手机收起表单（推 `colleague.form.closed`）。
    pub notify_closed: bool,
    /// 手机确认还在等回执：`Ok(outcome)` 或 `Err(code)`。
    pub phone_ack: Option<(PhoneSubmit, Result<&'static str, &'static str>)>,
}

#[derive(Default)]
pub struct Registry {
    cards: HashMap<String, Armed>,
    /// device_id → (连接序号, 是否声明了 colleague_confirm)。
    sessions: HashMap<String, (u64, bool)>,
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

pub fn registry() -> MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner())
}

/// `settle` 收到不在 [`close_reason::ALL`] 里的原因；登记表不动（与密钥卡同一个类型）。
pub(crate) use super::secret_input::UnknownCloseReason;

/// 本机这一端（图形版卡片 `mobile_colleague_claim`、宿主确认卡执行路径）发送 / 取消前抢锁，抢到 `Claimed` 才能执行；`Phone` 表示手机已在确认。两种宿主都编。
pub(crate) fn claim(need_id: &str) -> MobileColleagueClaim {
    registry().claim_desktop(need_id)
}

/// 本机这一端执行完后了结：`reason = None` 表示处理失败、把锁放回（手机在等的回
/// `colleague_send_failed`）；否则卡移出登记表、回执在等的手机、让其余手机收起表单。两种宿主都编。
pub(crate) fn settle(need_id: &str, reason: Option<&str>) -> Result<(), UnknownCloseReason> {
    if reason.is_some_and(|reason| !close_reason::ALL.contains(&reason)) {
        return Err(UnknownCloseReason);
    }
    let settled = registry().settle(need_id, reason);
    super::colleague_confirm_flow::deliver(need_id, reason, settled);
    Ok(())
}

/// 卡此刻锁在手机上（`colleague.submit` 核对通过、还没了结）：宿主替手机执行前核对（只给手机替同事执行用，Me 已剥）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn held_by_phone(need_id: &str) -> bool {
    registry()
        .cards
        .get(need_id)
        .is_some_and(|armed| armed.state == CardState::Phone)
}

impl Registry {
    /// 登记一张卡；已登记的同一张卡不重复登记（token 不变），只跟上截止时间。返回新登记的卡。
    pub fn arm(
        &mut self,
        card: MobileColleagueCard,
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
            phone: None,
        };
        self.cards.insert(armed.card.need_id.clone(), armed.clone());
        Ok(Some(armed))
    }

    /// 桌面卡片发送 / 取消前，或手机经 `need.resolve` 取消前抢锁。
    pub(crate) fn claim_desktop(&mut self, need_id: &str) -> MobileColleagueClaim {
        match self.cards.get_mut(need_id) {
            None => MobileColleagueClaim::NotArmed,
            Some(armed) if armed.state == CardState::Phone => MobileColleagueClaim::Phone,
            Some(armed) => {
                armed.state = CardState::Desktop;
                MobileColleagueClaim::Claimed
            }
        }
    }

    /// `reason = None`：处理失败，把锁放回（手机在等的回 `colleague_send_failed`）。
    /// `Some(reason)`：卡已了结，移出登记表，token 随之作废。
    pub(crate) fn settle(&mut self, need_id: &str, reason: Option<&str>) -> Settled {
        let Some(reason) = reason else {
            let Some(armed) = self.cards.get_mut(need_id) else {
                return Settled::default();
            };
            armed.state = CardState::Open;
            let phone_ack = armed.phone.take().map(|p| (p, Err(code::SEND_FAILED)));
            return Settled {
                notify_closed: false,
                phone_ack,
            };
        };
        let Some(armed) = self.cards.remove(need_id) else {
            return Settled::default();
        };
        let result = match reason {
            close_reason::ANSWERED_ON_PHONE => Ok(armed.card.kind.outcome()),
            close_reason::EXPIRED => Err(code::EXPIRED),
            _ => Err(code::ALREADY_RESOLVED),
        };
        Settled {
            notify_closed: true,
            phone_ack: armed.phone.map(|p| (p, result)),
        }
    }

    /// 手机确认：核对 token、状态、截止时间、动作和收件人，通过就把卡锁给这台手机。
    pub fn begin_phone(
        &mut self,
        submit: &Submit,
        phone: PhoneSubmit,
        now_ms: i64,
    ) -> Result<Armed, &'static str> {
        let armed = self
            .cards
            .get_mut(&submit.need_id)
            .ok_or(code::CARD_INVALID)?;
        if !constant_time_eq(armed.token.as_bytes(), submit.token.as_bytes()) {
            return Err(code::CARD_INVALID);
        }
        if armed.state != CardState::Open {
            return Err(code::BUSY);
        }
        let expired = armed
            .card
            .expires_at
            .is_some_and(|deadline| now_ms + EXPIRY_MARGIN_MS >= deadline);
        if expired {
            return Err(code::EXPIRED);
        }
        let kind = armed.card.kind;
        if submit.action != kind.action()
            || (kind == MobileColleagueKind::TaskDispatchConfirm && submit.note.is_some())
        {
            return Err(code::BAD_REQUEST);
        }
        if armed.card.unresolved() {
            return Err(code::RECIPIENTS_UNRESOLVED);
        }
        armed.state = CardState::Phone;
        armed.phone = Some(phone);
        Ok(armed.clone())
    }

    /// 事件没送到前端：把锁放回，手机那边由调用方直接回执。
    pub fn release_phone(&mut self, need_id: &str) {
        if let Some(armed) = self.cards.get_mut(need_id) {
            if armed.state == CardState::Phone {
                armed.state = CardState::Open;
                armed.phone = None;
            }
        }
    }

    /// 仍待确认的卡，重连后补推用。
    pub fn open_cards(&self) -> Vec<Armed> {
        self.cards.values().cloned().collect()
    }

    pub fn session_opened(&mut self, device_id: &str, conn_id: u64, capable: bool) {
        self.sessions
            .insert(device_id.to_owned(), (conn_id, capable));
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
#[path = "colleague_confirm_tests.rs"]
mod tests;
