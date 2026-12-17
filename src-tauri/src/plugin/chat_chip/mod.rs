//! 对话包裹（0.4.6，草案 uiux-1125/plugin-chip §1、§2）。
//!
//! - `image`：包裹图标的文件头嗅探（PNG / JPEG / WebP / GIF / SVG）；
//! - `package`：安装、打包时核对清单引用的图标和附件（大小、是不是图片），展示期读图标；
//! - `view`：交给前端的形状（`PluginChatChip` / `PluginChatChipDecl`）与 overrides 入参；
//! - `request`：overrides 与 Worker 返回的 `insert` 的长度、路径校验；
//! - `resolve`：按 locale 合成包裹（标题、说明、label、open），纯函数；
//! - `attach`：放入前核对包内附件（在 `files` 里、哈希一致、大小不超限）。
//!
//! 复制到对话附件目录走 `chat_attachment_copy_local` 同一套实现，在命令层
//! `commands::plugins::chat_chip` 里调。

pub mod attach;
pub mod image;
pub mod package;
pub mod request;
pub mod resolve;
pub mod view;

#[cfg(test)]
mod attach_tests;
#[cfg(test)]
mod image_tests;
#[cfg(test)]
mod package_tests;
#[cfg(test)]
mod request_tests;
#[cfg(test)]
mod resolve_tests;
