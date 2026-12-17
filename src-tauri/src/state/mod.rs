//! Tauri 应用状态聚合点。
//!
//! 历史上 `state/mod.rs` 同时承担了字段定义、生命周期助手、sidecar 后置
//! 初始化、scope 推送、历史迁移多重职责，单文件超过 2300 行。P7-4/P7-5
//! 后续评审把二轮残留继续拆开，本文件保持聚合入口。
//! 物理拆成专域子模块（[`paths`] / [`types`] / [`stream_abort`] /
//! [`lifecycle`] / [`sidecar_runtime`] / [`initialize`] / [`migrate_v1_v2`]），本文件回归
//! "聚合 + re-export" 的窄责任，对外公开 API 形状（`state::AppState` /
//! `state::SidecarLifecycle` / `state::ScopeIdentity` 等）保持不变。
//!
//! - [`sidecar_lifecycle`]：sidecar 生命周期状态机原子（`SidecarLifecycle`）。
//! - [`paths`]：用户数据目录段名常量、租户路径形状、v0→v1 迁移。
//! - [`types`]：[`AppState`] / [`ScopeIdentity`]。
//! - [`stream_abort`]：[`StreamAbortSlot`] 与 single-flight 会话计数。
//! - [`stream_liveness`]：撞槽时判断旧流死活（僵尸流槽回收，Q-286-3）。
//! - [`lifecycle`]：lifecycle handle 写入收敛点 + sidecar ready/failed
//!   emit 包装；本模块**所有**业务路径写 lifecycle 必须经此 helper。
//! - [`sidecar_runtime`]：[`push_scope_to_sidecar`] / [`resync_sidecar_scope`] /
//!   启动重试编排。
//! - [`sidecar_scope_cache`]：scope 载荷、按端口的已推摘要与切换去重（去抖 + 比对）。
//! - [`sidecar_skill_sync`]：sidecar 就绪后的技能注册表同步（延后到后台）。
//! - [`initialize`]：`initialize_on` 构造入口 + 一级目录创建；`initialize_gui` 是图形版入口，
//!   [`state_host`] 是 `AppState` 持有方接口（图形版 tauri `manage`，纯终端宿主 `OnceLock`）。
//! - [`gateway_ports`]：Security Gateway 主端口与插件 UI 端口的挑选（两者必须不同）。
//! - [`migrate_v1_v2`]：v1 扁平 conversations 布局到容器布局的一次性迁移。
//! - [`switch_timing`]：账号切换等锁 / 取消流槽的脱敏耗时日志（0003）。

mod sidecar_lifecycle;

pub mod paths;

mod account_claim;
mod account_scope;
mod account_switch;
#[cfg(feature = "gui")]
pub(crate) mod account_switch_gui;
mod ai_runtime_init;
mod channel_init;
mod emitter_init;
mod gateway_ports;
mod initialize;
#[cfg(feature = "gui")]
mod initialize_gui;
mod lifecycle;
mod migrate_v1_v2;
mod plugin_workspace_init;
mod sidecar_runtime;
mod sidecar_scope_cache;
mod sidecar_skill_sync;
mod skill_install_init;
mod state_host;
mod storage_upgrade;
mod stream_abort;
mod stream_liveness;
pub(crate) mod switch_timing;
mod types;

#[cfg(test)]
mod account_scope_tests;
#[cfg(test)]
mod module_invariants;
#[cfg(test)]
mod storage_locator_parity_tests;

#[cfg_attr(feature = "me", allow(unused_imports))]
pub(crate) use account_scope::{resolve_account_scope, LOCAL_AUTH_TENANT_ID};
pub use account_scope::{AccountScope, AccountScopePhase, AccountScopeSnapshot, AccountScopeToken};
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use account_switch::{switch_to_persisted_identity, AccountScopeSwitchResult};
pub use sidecar_lifecycle::SidecarLifecycle;
pub(crate) use state_host::StateHost;
pub use storage_upgrade::storage_upgrade_pending;

pub use sidecar_runtime::{
    push_scope_to_sidecar, resync_sidecar_scope, start_sidecar_runtime, SidecarStartContext,
};
pub(crate) use sidecar_scope_cache::{push_scope_if_changed, pushed_user_root};
pub use stream_abort::{
    next_stream_session_id, ActiveStreamStatus, ActiveStreamView, RegisterStreamResult,
    StreamAbortSlot, StreamRegistry,
};
pub use stream_liveness::{
    classify_busy, BusyVerdict, ReclaimPolicy, ReclaimReason, SidecarIdentity, StreamLiveness,
};
pub use types::{AppState, ScopeIdentity};
