//! sidecar 运行期启动编排：scope 推送、技能 reload、启动重试。
//!
//! 按职责拆为两个子模块（本文件只做门面与重导出，对外路径不变）：
//! - [`scope_push`]：
//!   - [`push_scope_to_sidecar`]：把用户目录与 identity 推到 sidecar
//!     `/api/v1/settings/scope`。**致命**步骤——失败必须把生命周期写
//!     `Failed`。
//!   - [`resync_sidecar_scope`]：sidecar 自述 `SCOPE_NOT_PUSHED` 时的补推自愈
//!     （带单飞与冷却）。
//!   - 启动期带指数退避的 scope 推送重试。
//! - [`startup`]：
//!   - [`start_sidecar_runtime`]：sidecar spawn + 重试 + post-init 编排，
//!     全程通过 [`crate::state::lifecycle`] helper 写生命周期。
//!   - `post_sidecar_init`：scope 推送 + 技能 reload + 延后到后台同步 `skill_registry`
//!     表，后两步**降级**（`tracing::warn!`）。
//!
//! - [`auto_restart`]：已就绪的一代崩溃后按预算自动重启。
//!
//! 任何新增的"致命后置步骤"必须先更新 `state::sidecar_lifecycle` 模块注释
//! 与 `docs/events.md` §2.3 的 `Ready` 契约。

mod auto_restart;
mod scope_push;
mod startup;

#[cfg(test)]
mod tests;

pub use scope_push::{push_scope_to_sidecar, resync_sidecar_scope};
pub use startup::{start_sidecar_runtime, SidecarStartContext};
