//! 新对话示例卡（方案 uiux-1118/example-cards-v2 §4.1、§4.3、§4.5）。
//!
//! - `image`：背景图字节级检查（PNG / JPEG / 静态 WebP，≤256KB，宽高 ≤1440，不收动图）；
//! - `package`：安装、打包时对清单引用的背景图做硬校验；
//! - `view`：交给前端的卡片形状（i18n 已解析、动作已按授权降级、背景已校验）；
//! - `resolve`：把一个插件的静态卡与动态卡缓存合成 `view`；
//! - `provider`：动态卡 `starter.list` 的内存缓存、刷新节流与返回值校验；
//! - `request`：命令入参（locale）与 invoke 返回的 `opens` 校验；
//! - `usage`：插件最近使用时间，宿主据此排插件之间的先后（§4.3 第 2 条）；
//! - `view_target`：打开「查看」浮层前在当前列表里找卡、取 view，及对应错误码。

pub mod image;
pub mod package;
pub mod provider;
pub mod request;
pub mod resolve;
pub mod usage;
pub mod view;
pub mod view_target;

#[cfg(test)]
mod request_tests;
#[cfg(test)]
mod view_tests;
