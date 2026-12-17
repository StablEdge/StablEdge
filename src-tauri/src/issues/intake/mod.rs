//! 外部任务准入（41-3）：同事在 GitHub、飞书、团队指派里派给我的任务，以及外部事件自动接单，
//! 都先进「待接入」，本人点「接入」才进任务板（按 41-2 签授权），点「拒绝」回复来源并留记录。
//!
//! - 入口：[`flow::submit_trigger`]（本机轮询，自己开事务）与 [`flow::submit_trigger_on`]
//!   （41-4 拉取出口，在调用方的写事务里）；调用方都从 [`flow`] 直接引用；
//! - 第一层确定性判定：[`gate`]；第二层模型研判：[`judge`]（调 sidecar）+ [`flow::apply_judgement`]；
//! - 去重：[`trigger_id`] 确定性 id + 研判线程锁；
//! - 回复来源：[`reply_queue`] 持久化副作用队列，回执只追加；
//! - 来源客户端：[`sources`]；运行时轮询与启动补拉：[`poller`]；
//! - 飞书派任务接到远端控制渠道：[`channel_hook`]（认领与入列）、[`channel_reply`]（拒绝通知经渠道发）、
//!   [`channel_backfill`]（离线补拉与游标）、[`channel_check`]（连接校验的具名问题）、
//!   [`dedupe_key`]（回复去重键）；
//! - 对话里的 Agent 新建待办（Q98）：[`agent`] 入列、[`agent_accept`] 接入与投递放行，
//!   拒绝时经回复队列给来源对话发一条跨对话消息（[`agent_notice`]）。
//! - 外部来源接入后交给 Agent（Q175-D5）：[`handoff_rules`] 纯判定、[`external_accept`] 落库与投递放行。
//! - 回写来源（Q175-D4）：[`writeback`] 完成钩子与草稿、[`writeback_queue`] 队列读写、
//!   [`writeback_send`] 按来源发送与结算、[`writeback_view`] 界面形状、[`writeback_schema`] 迁移。
//! - 公开仓库接单（Q308）：[`public_gate`] 外部人员的准入、限流与标记，[`public_types`] /
//!   [`public_constants`] 形状与常量。
//! - 外部任务的提醒名单（Q332）：[`notify_watch`] 判定与规整。
//! - 任务的发起人显示名（待办历史 F5 按对方搜索）：[`actor_names`]。
//! - 外部平台来源（0.4.7）：[`source_settings`] 每个来源的开关 / 模式 / 白名单，[`host_void`]
//!   宿主作废（全量比对发现被取代或已终态，`decided_by = host`）；P8 界面用的列表行摘要 [`ext_summary`]（`IntakeItem.ext`）
//!   与收起的条目 [`voided`]（本人拒绝 + 宿主作废，近 7 天）。

pub mod actor_names;
pub mod agent;
pub mod agent_accept;
pub mod agent_constants;
pub mod agent_notice;
pub mod agent_route;
pub mod agent_types;
pub mod channel_backfill;
// 补拉的生产端口与拉起入口：两种宿主启动时拉起（`host::startup`），经宿主上下文取 `AppState`。
pub mod channel_backfill_runtime;
pub mod channel_check;
pub mod channel_constants;
pub mod channel_hook;
pub mod channel_reply;
pub mod constants;
pub mod credentials;
pub mod decide;
pub mod decision_constants;
pub mod dedupe_key;
pub mod ext_summary;
pub mod external_accept;
pub mod flow;
pub mod followup_comments;
pub mod forge_check;
pub mod gate;
pub mod handoff_constants;
pub mod handoff_rules;
// 外部平台来源才用（团队版）；Me 档只编不用。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod host_void;
pub mod judge;
pub mod judge_client;
pub mod judge_request;
mod notify_new;
pub mod notify_watch;
pub mod poller;
pub mod public_constants;
pub mod public_gate;
pub mod public_types;
pub mod reply_drain;
pub mod reply_queue;
pub mod runtime;
pub mod schema;
pub mod service;
pub mod settings;
mod settings_store;
pub mod source_settings;
pub mod sources;
pub mod store;
pub mod tick_report;
pub mod trigger_id;
pub mod types;
pub mod voided;
pub mod writeback;
pub mod writeback_constants;
pub mod writeback_queue;
pub mod writeback_schema;
pub mod writeback_send;
pub mod writeback_view;
