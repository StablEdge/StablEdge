//! 进程级的确认卡登记处（方案 C，手机随行确认转发卡与派待办卡）。
//!
//! 各条终端连接的 [`Cards`] 只给自己的 `question.confirm` 用；手机提交 `colleague.submit` 时只知道提问
//! id，要在这里找卡。宿主每起一轮（`tui_bridge::turn::run_turn`，不论帧推给终端连接、手机业务层还是
//! 投递轮）都把提问帧里的确认卡登记进来，一轮结束清掉这一轮还没动过的。复用 [`Cards`]（同样最多
//! [`super::registry::MAX_CARDS`] 张、状态只往前走）。
//!
//! 这里的状态只管手机这条路自己；同一张卡终端和手机谁先执行由 `share_memo`
//! （[`super::share_exec::run_once`] / [`super::task_dispatch_exec::run_once`]）把关。手机能确认的卡
//! （[`Kind::uses_phone_lock`]：转发卡、派待办卡）新到的、一轮结束没动过的交给手机适配层
//! （[`phone_lock::offer`] / [`phone_lock::withdraw`]）决定要不要推表单、收表单。

use std::sync::{Mutex, MutexGuard, OnceLock};

use serde_json::Value;

use super::frame::cards_in;
use super::registry::{Card, CardKey, CardState, Cards};
use super::{phone_lock, Kind, Refusal};

fn shared() -> MutexGuard<'static, Cards> {
    static SHARED: OnceLock<Mutex<Cards>> = OnceLock::new();
    SHARED
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 一轮的一帧：提问帧里的确认卡登记进来（同一张卡的重复帧不覆盖）；新到的、手机能确认的卡交给手机适配层。
pub(crate) fn observe_frame(stream_id: &str, thread_id: &str, frame: &Value) {
    let observed = cards_in(frame);
    if observed.is_empty() {
        return;
    }
    let scope = crate::host::try_app_state().and_then(|state| state.issue_account_scope_token());
    let mut fresh = Vec::new();
    {
        let mut cards = shared();
        for observed in observed {
            let card = Card::new(observed, scope.clone(), thread_id, stream_id);
            let known = cards
                .find(&card.key.question_id, Some(&card.key.sub_id))
                .is_some();
            cards.observe(card.clone());
            if !known && card.kind.uses_phone_lock() {
                fresh.push(card);
            }
        }
    }
    for card in fresh {
        phone_lock::offer(card);
    }
}

/// 一轮结束：清掉这一轮还待确认的卡，推给手机的表单一并收起。
pub(crate) fn forget_stream(stream_id: &str) {
    let dropped = {
        let mut cards = shared();
        let dropped = cards.open_in_stream(stream_id);
        cards.forget_stream(stream_id);
        dropped
    };
    for card in dropped.iter().filter(|card| card.kind.uses_phone_lock()) {
        phone_lock::withdraw(&card.key.question_id);
    }
}

/// 手机确认：按提问 id 找卡（这次提问里的第一张），只认手机表单那一类 `kind`，置执行中。
#[cfg_attr(feature = "me", allow(dead_code))] // 下面四个只给手机替同事执行用，Me 已剥
pub(crate) fn begin(question_id: &str, kind: Kind) -> Result<Card, Refusal> {
    let mut cards = shared();
    let (card, _) = cards.find(question_id, None).ok_or(Refusal::NotFound)?;
    if card.kind != kind {
        return Err(Refusal::UnsupportedKind);
    }
    cards.begin(&card.key)
}

/// 执行前被拦下或没执行成：退回待确认。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn reopen(key: &CardKey) {
    shared().reopen(key);
}

/// 执行完（或别处已了结）：了结。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn resolve(key: &CardKey, marker: &str) {
    shared().resolve(key, marker);
}

/// 这张卡还登记着、还待确认（准备手机表单期间一轮可能已结束、卡可能已被执行）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn is_open(key: &CardKey) -> bool {
    shared()
        .find(&key.question_id, Some(&key.sub_id))
        .is_some_and(|(_, state)| state == CardState::Open)
}
