//! 专注模式：锁定一扇或几扇应用窗口、或者整块显示器，由宿主用代码盯着画面变化，变了才交给
//! agent 处理（分析终端报错、回复客户消息、把复杂问题上报给用户……具体怎么做由用户描述）。
//!
//! 盯画面这件事不经过模型：每秒取一帧、按格子比亮度（[`change`]），没变化就不花一个 token。
//! 取帧与可锁定目标的枚举在 [`capture`]，取帧循环与事件在 [`watch`]。
//! 应用内终端按文字盯（报错关键词 / 非 0 退出码），在 [`terminal_watch`]；本机或 SSH 远端的
//! 日志文件按行盯，在 [`file_watch`]。
//! 终端版选屏幕和窗口用的临时小窗在 [`pick_window`]。
//!
//! 屏幕与窗口这一半（取帧、比画面、换壁纸、选择小窗）只在 `focus-screen` 特性下编译：纯终端
//! 宿主 `stabledge-host` 只留终端日志专注（Q-238 甲），不加载 user32 / gdi32。[`capture`] 里
//! 目标的类型照常编译，桥要用它们解析并拒绝视觉目标。

pub mod capture;
#[cfg(feature = "focus-screen")]
pub mod change;
// 日志文件盯梢只由图形版命令（`commands::focus_file`）启动，跟读和发事件都要经手应用句柄。
#[cfg(feature = "gui")]
mod file_remote;
pub mod file_tail;
#[cfg(feature = "gui")]
pub mod file_watch;
pub mod log_scan;
#[cfg(feature = "focus-screen")]
pub mod pick_window;
pub mod region;
pub mod store;
pub mod terminal_watch;
#[cfg(feature = "focus-screen")]
pub mod wallpaper;
pub mod watch;
