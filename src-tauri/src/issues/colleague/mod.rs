//! 同事接手「远端负责人」（Q175-D6）：把任务派给团队里的同事，经 UB 的派任务（share + task）
//! 往返状态。开关 [`constants::COLLEAGUE_TASK_ENABLED`] 0.4.5 起打开（Q227）；对方 Agent
//! 接手另有开关 `COLLEAGUE_AGENT_TAKEOVER_ENABLED`（前端与 Python 侧），仍关闭。
//!
//! - [`schema`]：`issue_colleague_task` 映射表（可重复执行的迁移）。
//! - [`model`]：任务行上带出的远端派任务信息。
//! - [`transitions`]：派任务状态迁移表（发给 UB 之前先拦一遍）。
//! - [`store`]：映射表读写。
//! - [`assign`]：派出方的发前组装与派出后落库；[`reassign`]：改回自己、改给 Agent（不受开关影响）。
//! - [`dispatch_store`]：派出前的预登记（重试沿用同一个 `request_id`）。
//! - [`remote`]：远端状态回流（按 `status_at` 幂等）。
//! - [`accept`]：接收方「接受任务」，与「加入待办」按 share_uuid 共用一条任务。
//! - [`actions`]：本人动作按角色与迁移表先拦；[`act`]：把这一步发给 UB 并核对回的状态。
//! - [`recall`]：派出方「收回」（UB 取消 → 本机改回自己、删映射）。
//! - [`dispatch_records`]：派出记录（待办历史 F3），读时从任务历史推导每一次派出的结局。
//! - [`started`]：接收方本机「开始做 / 撤回开始」；[`upload_hook`]：本地状态变了通知上传（Q242 实现）。
//!
//! StablEdge Me 没有同事派任务（经 UB 的 share，Q-604 乙）：接受、发 UB、收回三块（`accept`、`act`、
//! `recall`）只在团队版编；映射表、模型和迁移照编，老库里的列和行原样保留。

#[cfg(not(feature = "me"))]
pub mod accept;
#[cfg(not(feature = "me"))]
pub mod act;
pub mod actions;
pub mod assign;
pub mod constants;
pub mod dispatch_records;
pub mod dispatch_store;
pub mod model;
pub mod reassign;
#[cfg(not(feature = "me"))]
pub mod recall;
pub mod remote;
pub mod schema;
pub mod started;
pub mod store;
pub mod transitions;
pub mod upload_hook;
