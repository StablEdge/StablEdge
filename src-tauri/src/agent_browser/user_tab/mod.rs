//! `target="user"` 写动作：Agent 直接操作编辑区内嵌浏览器标签（仅工作区形态）。
//!
//! - [`target`]：用户标签解析（读写共用的唯一 resolver）与形态门禁；
//! - [`cdp`]：内嵌 WebView2 上的 DevTools 协议调用；
//! - [`scripts`]：注入页面的定位 / 聚焦 / JS 包装脚本；
//! - [`actions`]：click / type / press_key / js / navigate / scroll（scroll 的脚本在 `agent_browser::scroll`）；
//! - [`codes`]：错误码（消息格式 `CODE: 说明`）；
//! - [`acting`]：租约簿记（开始 / 步骤 / 停止 / 接手 / 结束，PAGE_CHANGED 判定），纯逻辑；
//! - [`input_watch`]：用户接手检测（Win32 低级输入钩子 + 非注入标志 + 命中 HWND）；
//! - [`events`]：指示条事件发送与簿记 / 钩子接线。
//!
//! 岛形态下用户页面仍只读（`BROWSER_USER_TAB_READONLY_SURFACE`），读取见
//! `service::user_page`。Linux 上两种形态都只读，同一个错误码，在解析标签、显示
//! 「Agent 正在操作」之前就拒（[`target::ensure_writable`]）。
//!
//! 纯终端宿主（不带 `gui`）没有内嵌浏览器：只编 `codes` / `target`（外部会话判定）/
//! `write`（入参形状），写动作由 `headless` 校验后回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`。

#[cfg(feature = "gui")]
pub mod acting;
#[cfg(feature = "gui")]
pub mod actions;
#[cfg(feature = "gui")]
pub mod cdp;
pub mod codes;
#[cfg(feature = "gui")]
pub mod events;
#[cfg(not(feature = "gui"))]
pub mod headless;
#[cfg(feature = "gui")]
pub mod input_watch;
#[cfg(feature = "gui")]
pub mod scripts;
pub mod target;
pub mod write;

#[cfg(feature = "gui")]
pub use actions::run_user_write;
#[cfg(not(feature = "gui"))]
pub use headless::run_user_write;
pub use write::UserWrite;
