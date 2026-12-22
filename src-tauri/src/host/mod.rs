//! 宿主能力接口（方案 C 第 1a 步）。
//!
//! 业务代码不再直接持有 tauri `AppHandle`，而是经进程级 [`context()`] 取宿主能力：
//!
//! - [`events`]：发事件 / 订阅事件（[`events::HostEvents`]、[`events::EmitTarget`]）；
//! - [`paths`]：资源目录与以应用标识命名的目录（[`paths::HostPaths`]）；
//! - [`context::HostContext`]：把上面两项与 `AppState` 来源收在一起；
//! - [`access`]：业务代码常用的三个捷径（取 `AppState`、发事件、订阅事件）；
//! - [`attention`]：提醒事件源（轮次结束、待审批 / 提问 / 待确定、定时轮结束；收件类见
//!   [`attention_inbox`]），手机推送与宿主通知都订它；
//! - [`lock`]：启动时拿宿主锁（图形版第 1b 步、终端宿主第 2 步）；
//! - [`environment`]：在不在 SSH 下、有没有图形会话、只在有图形会话时开浏览器（方案 C O1）；
//! - [`capabilities`]：宿主现在做得到哪些事（截屏、Agent 浏览器、系统通知），下发给 sidecar 与终端桥；
//! - [`oauth_flow`]：四类授权服务层共用的 `FlowStarted` 等形状；
//! - [`deep_link`]：deep-link 回调收口（[`on_deep_link`]）；
//! - [`delivery`]：没有窗口时的空闲对话投递环（来信、任务、子代理、定时、问题回传）；
//! - [`role`]：本进程是图形版还是终端宿主 `stabledge-host`；
//! - [`shutdown`]：退出清理（图形版 `RunEvent::Exit` 与终端宿主共用）；
//! - [`startup`]：启动期资源检查与 `AppState` 就绪后的后台任务（两种宿主共用）。
//!
//! 两种实现：tauri 实现（`gui` 子模块，只在 `gui` feature 下编）与纯终端宿主实现（[`headless`]，
//! `stabledge-host` 用；不依赖 tauri，两种 feature 下都编）。

pub mod access;
pub mod attention;
mod attention_decisions;
mod attention_frames;
pub(crate) mod attention_inbox;
mod attention_plan;
pub(crate) mod attention_schedule;
mod attention_task;
pub mod bus;
pub mod capabilities;
pub mod constants;
pub mod context;
pub mod deep_link;
pub(crate) mod delivery;
pub mod environment;
pub mod events;
#[cfg(feature = "gui")]
pub mod gui;
pub mod headless;
#[cfg(any(windows, target_os = "macos"))] // mac 分支 §63：macOS 的锁是 flock
pub mod lock;
pub mod oauth_flow;
pub mod paths;
pub mod role;
pub(crate) mod shutdown;
pub(crate) mod startup;

#[cfg(test)]
mod bus_tests;
#[cfg(test)]
mod constants_tests;
#[cfg(test)]
mod context_tests;
#[cfg(test)]
pub(crate) mod test_support;

pub use access::{app_state, emit, subscribe, try_app_state};
pub use context::context;
pub use deep_link::on_deep_link;
