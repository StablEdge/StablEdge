//! 对话定时（「对话里一句话定时」，方案 `对话定时-实施方案-1111.md`）。
//!
//! 定时项与运行记录落在 `user.db` 的 `thread_schedule` / `thread_schedule_run`（v65，表结构与
//! 迁移在 `storage::db::thread_schedule`），`next_due_at` 落盘、已含 jitter。自己一条 30 秒 tick
//! （[`tick`]，由 `task_sched::scheduler::start` 拉起）：中断恢复 → 绝对单次重算 → 触发到期项 →
//! 保留策略。到期后由前端投递器在两轮之间发一轮 `scheduled_task` 系统轮（H2）。
//!
//! - 对外契约（C0）：[`types`]、[`vocab`]、[`codes`]、[`routes`]（`/secure/schedule/*`）；命令在
//!   `commands::thread_schedule`，注册在 `command_registry/task.rs`。
//! - 规则：[`rule`]（落库形态互转）、[`normalize`]（入参 → 规则）、[`calendar`] / [`hourly`] /
//!   [`yearly`]（下一次槽位与 jitter）、[`tz`]（夏令时：空洞顺延、重叠取较早）、[`preview`]（展示字段）。
//! - 存储与业务：[`store`] / [`store_run`]（SQL）、[`dto`]、[`service`]（登记 / 列表）、
//!   [`lifecycle`]（取消 / 暂停 / 删除）、[`inbox`]（收件箱）、[`trigger`]（触发）、[`cascade`]
//!   （对话删除级联）、[`events`]（广播）。数值上下限在 [`constants`]。
//! - 投递（H2）：[`delivery`]（pending / claim，租约）、[`run_start`]（带 `schedule_run_id` 发轮时核对并
//!   转 running）、[`settle`]（结算状态机，含 released 放回）、[`store_lease`]（SQL）、
//!   [`create_target`]（`new_thread` 去处认领时建对话）。

mod calendar;
pub(crate) mod cascade;
pub mod codes;
pub(crate) mod constants;
mod create_target;
pub(crate) mod delivery;
mod dto;
pub(crate) mod events;
mod hourly;
pub(crate) mod inbox;
pub(crate) mod lifecycle;
mod normalize;
mod preview;
pub mod routes;
mod rule;
pub(crate) mod run_start;
pub(crate) mod service;
pub(crate) mod settle;
mod store;
mod store_lease;
mod store_run;
pub(crate) mod tick;
mod trigger;
pub mod types;
mod tz;
pub mod vocab;
mod yearly;

#[cfg(test)]
mod test_support;

/// 命令签名带不出来、前端要用的定时类型（两类事件 payload、网关 `when` / 规范化规则 / 预览），
/// 由 `codegen::export_command_bindings` 一行接入，导出到 `src/generated/commands.ts`。
#[cfg(feature = "codegen")]
pub(crate) fn register_specta_types(
    builder: tauri_specta::Builder<tauri::Wry>,
) -> tauri_specta::Builder<tauri::Wry> {
    builder
        .typ::<types::ThreadScheduleChangedPayload>()
        .typ::<types::ThreadScheduleRunChangedPayload>()
        .typ::<types::ScheduleWhen>()
        .typ::<types::NormalizedRule>()
        .typ::<types::SchedulePreview>()
}
