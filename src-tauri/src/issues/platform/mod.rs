//! 外部任务平台规格表（0.4.7 P1）：每个平台一行 [`PlatformSpec`]，任务 / 准入 / 同步按表查，
//! 不再在业务代码里按平台名穷举。
//!
//! - [`spec`]：规格的数据形状；[`table`]：表数据（厂商名只出现在这里与 [`adapters`]）。
//! - [`SourceId`]：外部来源 id，`IssueSource::External` / `IntakeSource::External` 的载荷，
//!   只能从表里非内置的行解析出来。
//! - 前端经 codegen 拿到同一份表（[`codegen_ts::export_platform_spec`] →
//!   `src/generated/platformSpec.ts`）。
//!
//! 失败即关闭：表里没有的字符串不是来源；表里有、但适配器还没落地（P2～P12）的外部平台，
//! 准入、回写、同步、执行封顶一律按「不支持 / 外部」处理。
//!
//! CLI 来源（0.4.7 P4）：[`cli_spec`] 规格格式与加载校验（数据在 [`specs`]）、[`cli_exec`] 后台执行器、
//! [`cli_adapter`] 通用适配器（实现 [`task_adapter::TaskPlatformAdapter`]，条目形状在 [`item`]）。
//!
//! 接进待办（0.4.7 P5，`docs/0.4.7-外部任务平台CLI来源方案.md` §A1 / §A2 / §A6 / §5）：
//! [`scheduler`] 按来源调度 → [`ext_compare`] 全量比对（逐条 [`ext_absorb`]，快照存 [`ext_item_store`]）
//! → [`ext_writeback`] 回写（act → reread，本地审计 [`ext_audit`]）；接受时 [`ext_accept`] 建映射；
//! 绑定的 options 与 probe 结果在 [`ext_binding`]，定位参数在 [`ext_locator`]，v12 表在 [`ext_schema`]。
//!
//! 审批同意 / 拒绝（0.4.7 P6，§5.4）：[`ext_decide`] 查齐 → 认领决定行（[`ext_decide_store`]，一条审批
//! 一个决定）→ act → reread 归类 → [`ext_decide_finish`] 一个事务落库；宿主入口 [`ext_decide_host`]（命令
//! `issue_ext_decide` 与无确认路由共用），无确认路由的鉴权真值表在 [`ext_decide_gate`]，事件在 [`ext_decide_events`]。
//!
//! 审计与上下文上传 UB（0.4.7 P11，§A6 / §A6.1）：runner [`ext_audit_runner`] 每轮先发审计行
//! [`ext_audit_upload`]（队列 [`ext_audit_queue`]），再传上下文包、报 drop [`ext_context_upload`]；返回分类与退避在
//! [`ext_audit_retry`]，HTTP 在 [`ext_audit_client`]。包由 sidecar 经 `/secure/issue/ext/context` 交来
//! （[`ext_context_prepare`]），宿主校验截断 [`ext_context_trim`]、落盘 [`ext_context_files`]、记状态 [`ext_context_store`]。
//!
//! 设置页与详情的宿主接口（0.4.7 P8，界面说明 §3.1）：来源状态、开关与立即刷新 [`ext_source`]（H1～H3），
//! 外部条目详情与最近一次决定 [`ext_item_view`]（H5）。

// 登记点（me-strip [registry]，Q-604 乙）：外部任务平台的接入、比对、回写、审批决定、审计上传与查人
// 建在任务同步之上，StablEdge Me 档整块不编，下面用 `team!` 挡掉的模块都在剥离清单里。两种形态都编的
// 只有：规格表与形状（`spec` / `table` / `source_id` / `adapters::native_constants`）、前端表导出（`codegen_ts`）、
// v12 建表（`ext_schema`，库结构两边一致）、准入要用的常量（`ext_constants`）与审批事件的形状。
macro_rules! team {
    ($($(#[$attr:meta])* $name:ident;)*) => {
        $($(#[$attr])* #[cfg(not(feature = "me"))] pub mod $name;)*
    };
}

team! {
    // TODO(2026-12-11, P8): 审批处理已由 P6（`ext_decide*`）接上；加载报告（`cli_spec::load_report`）与
    // 账号名（`ProbeReport::account_label`）由 P8 设置页显示，接上之前这三个模块里还有只在测试里用的条目。
    #[allow(dead_code)]
    cli_adapter;
    cli_exec;
    #[allow(dead_code)]
    cli_spec;
    ext_absorb;
    ext_accept;
    ext_audit;
    ext_audit_client;
    ext_audit_constants;
    ext_audit_queue;
    ext_audit_retry;
    ext_audit_runner;
    ext_audit_upload;
    ext_binding;
    ext_compare;
    ext_context_files;
    ext_context_prepare;
    ext_context_store;
    ext_context_trim;
    ext_context_upload;
    ext_decide;
    ext_decide_constants;
    ext_decide_finish;
    ext_decide_gate;
    ext_decide_host;
    ext_decide_store;
    ext_item_store;
    ext_item_view;
    ext_locator;
    ext_reconcile;
    ext_source;
    ext_trigger;
    ext_writeback;
    #[allow(dead_code)]
    item;
    person;
    scheduler;
    specs;
    task_adapter;
}
pub mod adapters;
pub mod codegen_ts;
// Me 档只有准入用其中两项（自己的 id 选项、日志目标），其余随外部平台不编。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod ext_constants;
// Me 档只剩 codegen 登记的形状（广播随审批决定只在团队版）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod ext_decide_events;
pub mod ext_schema;
pub mod source_id;
pub mod spec;
pub mod table;

pub use source_id::SourceId;
pub use spec::PlatformSpec;

/// 按 id 查一行。
pub fn spec_of(id: &str) -> Option<&'static PlatformSpec> {
    table::PLATFORM_SPECS.iter().find(|spec| spec.id == id)
}

/// 全部行，按表顺序。
pub fn all() -> &'static [PlatformSpec] {
    table::PLATFORM_SPECS
}

/// 非内置的外部平台 id（能解析成 [`SourceId`] 的行），按表顺序。目前只有测试逐行核对用。
#[cfg(test)]
pub fn external_ids() -> impl Iterator<Item = SourceId> {
    all().iter().filter_map(|spec| SourceId::parse(spec.id))
}

#[cfg(test)]
mod tests;
