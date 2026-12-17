//! 进行中的选择：`pick_id` → 结果回传端与请求。同一时间最多一条。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

use tokio::sync::oneshot;

use super::{PickError, PickOutcome, PickRequest};

struct PendingPick {
    outcome: oneshot::Sender<PickOutcome>,
    request: PickRequest,
}

static PICKS: LazyLock<Mutex<HashMap<String, PendingPick>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn picks() -> MutexGuard<'static, HashMap<String, PendingPick>> {
    PICKS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 登记一次选择；已有一条在进行时返回 [`PickError::Busy`]。
pub(super) fn register(
    pick_id: &str,
    request: PickRequest,
) -> Result<oneshot::Receiver<PickOutcome>, PickError> {
    let mut picks = picks();
    if !picks.is_empty() {
        return Err(PickError::Busy);
    }
    let (outcome, receiver) = oneshot::channel();
    picks.insert(pick_id.to_owned(), PendingPick { outcome, request });
    Ok(receiver)
}

/// 这次选择的请求（小窗 bootstrap 用）；已结束或不存在返回 `None`。
pub(crate) fn request_of(pick_id: &str) -> Option<PickRequest> {
    picks().get(pick_id).map(|pending| pending.request.clone())
}

/// 交出结果并注销。返回是否真的交出了（已结束的选择再交一次返回 `false`）。
pub(crate) fn settle(pick_id: &str, outcome: PickOutcome) -> bool {
    let Some(pending) = picks().remove(pick_id) else {
        return false;
    };
    // 接收端已经不在（调用方超时或被丢掉）时发送失败，无妨。
    let _ = pending.outcome.send(outcome);
    true
}

/// 不交结果直接注销（超时、调用方被丢掉、建窗失败）。
pub(super) fn forget(pick_id: &str) {
    picks().remove(pick_id);
}

/// 这次选择是否还在进行。
pub(super) fn is_pending(pick_id: &str) -> bool {
    picks().contains_key(pick_id)
}
