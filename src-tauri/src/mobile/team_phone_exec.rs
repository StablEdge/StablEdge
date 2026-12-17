//! 「手机替同事执行」的登记点（StablEdge Me D12b）：没有界面窗口时，宿主替手机执行转发卡、派待办卡，
//! 并给手机准备表单（`colleague_phone_exec`）。这一支只属于团队版。
//!
//! 个人版不编 `colleague_phone_exec`（导出时随清单剥掉），这里给出同名入口的空实现：
//! 不推表单、不收表单，手机提交时一律交回调用方（放锁并回「桌面不在」）。

// 文件原样挂在这里，它写的 `super::x` 落到本模块：把上一层用到的几项转进来。
#[cfg(not(feature = "me"))]
use super::{business, colleague_confirm, colleague_confirm_card, colleague_confirm_flow, service};

#[cfg(not(feature = "me"))]
#[path = "colleague_phone_exec.rs"]
mod colleague_phone_exec;

#[cfg(not(feature = "me"))]
pub(crate) use colleague_phone_exec::{offer, run_on_host, withdraw};

#[cfg(feature = "me")]
mod me {
    use crate::confirm_cards::Card;
    use crate::mobile::colleague_confirm::Armed;

    pub(crate) fn run_on_host(
        _device_id: &str,
        _frame_id: &str,
        _armed: &Armed,
        _note: Option<String>,
    ) -> bool {
        false
    }

    pub(crate) fn offer(_card: Card) {}

    pub(crate) fn withdraw(_need_id: &str) {}
}

#[cfg(feature = "me")]
pub(crate) use me::{offer, run_on_host, withdraw};
