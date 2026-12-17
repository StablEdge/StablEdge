//! 确认卡里只属于团队版的几类（StablEdge Me D12b R5/R6，登记点）：同事转发卡（`share*`）与
//! 「手机替同事执行」（`phone_exec` / `phone_dispatch` / `phone_form`）。
//!
//! 任务操作卡里经 UB 的同事派任务动作与留言（`task_action_colleague`，Q-604 乙）也挂在这里。
//!
//! 个人版不编本模块（`mod.rs` 里带 `cfg(not(feature = "me"))`），导出时这些文件随清单整块剥掉。
//! 文件原样挂在这里：它们写的 `super::x` 落到本模块，所以下面把上一层的共用件转进来，文件本身不用改。
//! `share_memo` / `share_constants` 不在这里：派待办卡的“只执行一次”也走备忘，两种形态都编。

use super::{
    answer_body, app_host, integer_of, markers, phone_lock, registry, share_constants, share_memo,
    shared, task_action, task_dispatch, task_dispatch_exec, text_of, Kind, Outcome, Refusal, Retry,
};

// 外部审批卡（`task_action.action = decide_external`）：外部任务平台建在任务同步之上，也只属于团队版
// （Q-604 乙）。Me 档里这类卡不认，按普通任务操作卡校验（未知动作被拒）。
#[path = "ext_decide.rs"]
mod ext_decide;
pub(crate) use ext_decide::{
    is_ext as ext_is, plan as ext_plan, run as ext_run, view as ext_view, ExtPlan,
};
#[path = "phone_dispatch.rs"]
mod phone_dispatch;
#[path = "phone_exec.rs"]
mod phone_exec;
#[path = "phone_form.rs"]
mod phone_form;
#[path = "share.rs"]
mod share;
#[path = "share_content.rs"]
mod share_content;
#[path = "share_exec.rs"]
mod share_exec;
#[path = "share_recipients.rs"]
mod share_recipients;
#[path = "share_redact.rs"]
mod share_redact;
#[path = "share_source.rs"]
mod share_source;
#[path = "share_view.rs"]
mod share_view;
#[path = "task_action_colleague.rs"]
mod task_action_colleague;

pub(crate) use phone_dispatch::execute_dispatch_for_phone;
pub(crate) use phone_exec::{execute_for_phone, is_recipients_field};
pub(crate) use phone_form::prepare_phone_form;
pub(crate) use share::{plan as share_plan, SharePlan};
pub(crate) use share_exec::card_summary as share_summary;
pub(crate) use share_exec::run_once as share_run_once;
#[cfg(test)]
pub(crate) use share_exec::ShareOutcome;
pub(crate) use share_view::{basic as share_basic_view, view as share_view, with_directory};
pub(crate) use task_action_colleague::{colleague_action, colleague_comment};
