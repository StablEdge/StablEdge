//! 任务（issue）：本机闭环 + 按「在等谁」推导状态（41-1），以及不可变授权记录与 Gateway 重校（41-2）。
//!
//! - 存储：每用户独立的 `issues.db`（[`store`]、[`migrations`]），存储层只有 open / ended；
//!   每个进程每个库只迁移一次（`store_verified`），之后开库只做只读检查。
//! - 状态：[`derive`] 的纯函数按「在等谁」推导，收件箱只列「需要我处理」的四类。
//! - 投递：[`delivery`] 队列 + 水位，前端以普通用户消息发出（只允许本人发起的任务）。
//! - 授权：[`tier`] 档位、[`mandate`] 不可变授权、[`revalidate`] 重校、[`audit`] 只追加审计。
//! - Gateway：[`gate`] 在推送 / 开 PR / 合并前重校，不通过转「等我审」；[`terminal_gate`] 与
//!   [`indirect_gate`] 拦受任务约束会话的常驻终端与间接执行工具；[`external_gate`] 让对话间消息、
//!   MCP 调用、CI/CD 写操作按「对外发消息」档重校，并拦浏览器写动作；[`push_guard`] 在执行层
//!   给 oneshot 子进程注入推送阻断环境。
//! - 双向同步（41-4）：[`sync`] 镜像到 GitHub Issues / 飞书项目，外部变更只进准入。
//! - 外部准入：[`intake`] 把 GitHub / 飞书 / 团队指派来的任务先放进「待接入」（41-3）。
//! - GitHub 凭据：[`forge_credential`] 是宿主共用的取令牌口径（只认代码托管里 github.com 的账号）。
//! - 进度摘要：[`progress`] 只读负责对话最新的计划清单（Q175 ③b）。
//! - 待办上云（Q242）：[`todo_meta`] 是 `issue` 的 v10 附加列，同步到 UB 待办见 `sync::stabledge_*`。
//! - 本人开始做（Q322）：[`self_start`] 记 `issue.self_started_at`，派生成「进行中」。
//! - 外部平台规格表（0.4.7）：[`platform`] 每个平台一行，来源 / 准入 / 同步按表查。
//! - 同事接手：[`colleague`] 把任务派给同事、经 UB 派任务往返状态（Q175-D6，默认关闭）。

pub mod agent;
pub mod agent_history;
pub mod agent_inbox;
pub mod agent_inbox_brief;
pub mod agent_inbox_card;
pub mod agent_inbox_constants;
pub mod agent_inbox_summary;
// 同事派任务只属于团队版：Me 档只编不用（调用方都在团队版代码里）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod assigner_relation;
pub mod audit;
pub mod binding;
pub mod classify;
pub mod classify_commit;
mod classify_external;
pub mod codes;
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod colleague;
pub mod commit_gate;
pub mod constants;
pub mod delivery;
pub mod delivery_claim;
pub mod derive;
pub mod dispatch_allowlist;
pub mod events;
pub mod exec_cap;
pub mod exec_cap_cache;
pub mod exec_cap_choice;
pub mod exec_cap_derive;
pub mod exec_cap_origin;
pub mod exec_cap_release;
// 外部任务平台的错误码：Me 档不编平台接入面，只留码值。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod ext_audit_codes;
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod ext_decide_codes;
pub mod external_gate;
pub mod forge_credential;
pub mod forge_credential_constants;
pub mod forge_credential_view;
pub mod gate;
pub mod gate_batch;
pub mod gate_read;
pub mod history_kind;
pub mod indirect_gate;
pub mod intake;
pub mod issue_type;
pub mod lifecycle;
pub mod links;
pub mod mandate;
mod message;
mod migrations;
pub mod model;
pub mod one_shot;
mod one_shot_fingerprint;
pub mod one_shot_legacy;
pub mod one_shot_shell;
pub mod owner;
pub mod pending_item;
pub mod platform;
pub mod progress;
pub mod push_guard;
pub mod recovery;
pub mod revalidate;
pub mod review;
mod review_constants;
pub mod rows;
pub mod self_start;
pub mod service;
pub mod store;
mod store_verified;
mod store_wal;
// 团队任务同步只属于团队版（Q-604 乙：Me 公开树整剥）。
#[cfg(not(feature = "me"))]
pub mod sync;
/// 本地待办也要用的同步相关部分（建表、路由类型、写操作钩子），两种形态都编。
pub mod sync_shared;
/// 团队版同步与外部任务平台的接入点（Me 档为空实现）。
pub mod team_platform;
pub mod terminal_gate;
pub mod tier;
pub mod todo_meta;
pub mod untrusted;
mod validate;

#[cfg(test)]
#[path = "tests/mod.rs"]
mod tests;
