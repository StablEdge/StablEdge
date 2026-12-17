//! 定时任务调度器（P4，设计真源 `docs/task/自动化任务中心设计.md` §7）。
//!
//! 形态：宿主 `AppState` 就绪后经 [`crate::runtime::spawn_background`] 拉起 tick loop
//! （[`headless_due::spawn`]，两种宿主共用）；每 tick 用**绝对时间戳**对比各任务的 `next_due`
//! （由 definition 的 schedule 推导，内存态不落盘），睡眠 / 挂起唤醒后立即收敛。
//!
//! 触发链（[`dispatch`]）：到期 → [`guard`] 检查（同 task 无活跃 run、全局并发未满）→
//! 无人值守校验 → 图形版有窗口时落 `queued` run 并 emit `TASK_DUE { task_id, run_id }` 交前端图引擎；
//! 否则预检通过就由宿主任务引擎（[`crate::task_engine`]）后台跑，预检不过记 `skipped`
//! （`TASK_SCHEDULE_NEEDS_GUI`，带节点）并提醒终端。被拦截 / 错过（超过一个周期）的触发点记
//! `skipped` run，绝不静默丢失（§5.4）。
//!
//! 依赖方向：`task_sched → commands::task_storage`（单向，§6.2）。

pub(crate) mod constants;
mod dispatch;
mod due;
pub(crate) mod due_registry;
mod guard;
// 两种构建都编：`host::headless` 在图形版构建里也照常编（单测与 `cargo check` 覆盖）。
pub(crate) mod headless_due;
pub(crate) mod monthly;
#[cfg(test)]
mod monthly_tests;
mod run_record;
// 图形版调度入口：带上前端执行器（找窗口要应用句柄）拉起共用的 tick loop。
#[cfg(feature = "gui")]
mod scheduler;
pub(crate) mod thread;

#[cfg(feature = "gui")]
pub use scheduler::start;
