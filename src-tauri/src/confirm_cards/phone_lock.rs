//! 派发卡和手机共用的确认锁（适配层）：手机端能确认同一张派发卡，两边先抢到的执行。
//!
//! 锁的键同图形版：`q:<提问 id>`。抢锁、了结走 `mobile::colleague_confirm` 的 `claim` / `settle`；
//! 没有手机登记这张卡时抢锁照常成功。
//! 碰手机模块的只有这里和 [`super::phone_form`] / [`super::phone_dispatch`]（表单形状），接口对齐时只改这几处。
//!
//! 纯终端宿主里手机也能确认转发卡和派待办卡：新到的卡交给 [`offer`]（没有界面窗口时准备表单登记
//! 给手机），一轮结束没动过的交给 [`withdraw`]；手机提交后宿主执行前用 [`held_by_phone`] 核对锁还在手机上。

use super::registry::Card;
use crate::mobile::colleague_confirm::{self, close_reason};
use crate::mobile::colleague_confirm_card::{MobileColleagueClaim, NEED_PREFIX};
use crate::mobile::team_phone_exec;

/// 同手机表单的 need id（`q:<提问 id>`）；表单本身只在团队版里准备。
fn need_id(question_id: &str) -> String {
    format!("{NEED_PREFIX}{question_id}")
}

/// 抢锁：手机正在确认这张卡时返回 `false`（不要执行）。
pub(crate) fn claim(question_id: &str) -> bool {
    !matches!(
        colleague_confirm::claim(&need_id(question_id)),
        MobileColleagueClaim::Phone
    )
}

/// 放锁：`resolved` 为真表示卡已了结（作过答），手机那边关卡；否则放回，手机可以再确认。
pub(crate) fn settle(question_id: &str, resolved: bool) {
    let reason = resolved.then_some(close_reason::ANSWERED);
    if colleague_confirm::settle(&need_id(question_id), reason).is_err() {
        tracing::warn!("confirm card phone lock close reason rejected");
    }
}

/// 卡此刻锁在手机上（手机提交已核对通过、还没了结）。
#[cfg_attr(feature = "me", allow(dead_code))] // 只给手机替同事执行用，Me 已剥
pub(crate) fn held_by_phone(question_id: &str) -> bool {
    colleague_confirm::held_by_phone(&need_id(question_id))
}

/// 新到一张手机能确认的卡（转发卡 / 派待办卡）：交给手机模块决定要不要推表单。
pub(crate) fn offer(card: Card) {
    team_phone_exec::offer(card);
}

/// 一轮结束这张卡还没动过：推给手机的表单收起。
pub(crate) fn withdraw(question_id: &str) {
    team_phone_exec::withdraw(&need_id(question_id));
}

#[cfg(test)]
mod tests {
    use super::need_id;

    #[test]
    fn need_id_matches_desktop_card() {
        assert_eq!(need_id("abc"), "q:abc");
    }
}
