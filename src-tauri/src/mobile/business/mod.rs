//! 已鉴权手机发来的业务帧（`protocol::BUSINESS_TYPES` 与云盘下载）交给谁处理：登记点。
//!
//! 这里只放 trait 与登记接口；处理方各在子模块：
//! - 图形版启动时登记窗口处理方（[`install_window`]，`window.rs`）：照旧发 `MOBILE_INBOUND` 给前端
//!   `src/features/mobile-companion`，前端处理完用 `mobile_ack` 回执，行为与改造前一致；
//! - 纯终端宿主兜底登记宿主业务层（[`install_default`]，`headless/`）：业务帧在宿主里按图形版前端
//!   同一套规则处理（含知识库、云盘下载、编辑重发、项目删除 / 转换），投影用共用的 [`view`]；
//! - 侧栏分组（`folder.*`、`conversation.move`）两种模式都在登记点先截下，由 `organize.rs` 在宿主里
//!   读写 user.db（`crate::folders_core`，与图形版侧栏、终端桥同一份）；
//! - 收件箱（`todo.list`、`channel_peer.*`，D9）同样两种模式都在登记点截下，由 `inbox.rs` 处理；
//! - 手机终端（`terminal.*`，§6.24）与新建待办（`todo.form` / `todo.create`，§6.25）也一样，
//!   分别由 `terminal.rs`、`todo_create.rs` 处理；对话明细分批加载（`conversation.outline` /
//!   `conversation.turns`，§6.26）由 `turn_pages.rs` 处理。
//!
//! 离线推送也看这里：窗口在时推送由前端触发（`bridgeNotify.ts`），宿主侧 `push_watch` 不推。
use std::sync::OnceLock;

use super::events::MobileInboundPayload;
use super::protocol::Frame;

mod headless;
mod inbox;
mod inbox_todo;
mod organize;
mod refusal;
mod terminal;
mod terminal_watch;
mod todo_create;
mod todo_create_args;
mod turn_pages;
mod turn_pages_args;
pub mod view;
#[cfg(feature = "gui")]
mod window;

pub(crate) use headless::{hitl_settled, HitlSettled};

/// 业务帧处理方。
pub(crate) trait BusinessFrames: Send + Sync + 'static {
    /// 是否由界面窗口处理。为真时离线推送由前端触发，宿主侧不推。
    fn is_window(&self) -> bool;
    /// 交出一条业务帧。返回 `Some(frame)` 表示当场回给手机的帧（通常是失败回执）；`None`
    /// 表示已接手，处理方之后自己回执。
    fn deliver(&self, payload: MobileInboundPayload) -> Option<Frame>;
}

static HANDLER: OnceLock<Box<dyn BusinessFrames>> = OnceLock::new();

/// 登记处理方。只认第一次：已登记过返回 false、不覆盖。
pub(crate) fn install(handler: Box<dyn BusinessFrames>) -> bool {
    HANDLER.set(handler).is_ok()
}

/// 图形版启动时登记窗口处理方（`host::gui::startup::register_mobile_window`，早于
/// [`super::autostart`]）。
#[cfg(feature = "gui")]
pub(crate) fn install_window() {
    if !install(Box::new(window::WindowFrames)) {
        tracing::warn!("mobile companion business frame handler already installed");
    }
}

/// 启动时（[`super::autostart`]）兜底：还没有人登记（纯终端宿主）就登记宿主业务层，并起它的
/// 后台（在跑轮次的订阅与推送循环），手机一上线就有快照。
pub(super) fn install_default() {
    if HANDLER.get().is_none() && install(Box::new(headless::HeadlessFrames)) {
        headless::start();
    }
}

/// 本进程有界面窗口接业务帧。
pub(super) fn window_present() -> bool {
    HANDLER.get().is_some_and(|handler| handler.is_window())
}

/// 交出一条业务帧（`server.rs` 调）。还没登记处理方时按终端宿主拒收；侧栏分组帧与收件箱帧不论
/// 哪种处理方都由宿主接手（[`organize`]、[`inbox`]），之后异步回执。
pub(super) fn deliver(payload: MobileInboundPayload) -> Option<Frame> {
    match HANDLER.get() {
        Some(_) if organize::handles(&payload.kind) => {
            organize::deliver(payload);
            None
        }
        Some(_) if inbox::handles(&payload.kind) => {
            inbox::deliver(payload);
            None
        }
        Some(_) if terminal::handles(&payload.kind) => {
            terminal::deliver(payload);
            None
        }
        Some(_) if todo_create::handles(&payload.kind) => {
            todo_create::deliver(payload);
            None
        }
        Some(_) if turn_pages::handles(&payload.kind) => {
            turn_pages::deliver(payload);
            None
        }
        Some(handler) => handler.deliver(payload),
        None => refusal::TerminalHostFrames.deliver(payload),
    }
}
