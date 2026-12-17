//! 诊断支持：运行环境信息（错误报告 / 日志包共用）与本地「打包日志」。
//!
//! - [`env`]：OS 名称与版本（Windows 含 build 号）、CPU 架构、构建渠道。
//! - [`bundle`]：按白名单收集日志、脱敏、限量后写 zip（纯本地，不联网、不上传）。
//! - [`export_core`]：不弹对话框的写包核心，图形版、终端桥 `diag.log_bundle`、离线打包共用。
//! - [`export`]：保存对话框 + 后台线程写包，供 `diagnostics_log_bundle_export` 调用。
//! - [`cli`]：`stabledge-host --log-bundle [dir]`，不起宿主只打包就退出。
//! - [`redact`]：打包专用的第二道脱敏（Cookie / Authorization / 路径中的用户名）。
//! - [`studio_residue`]：包内的插件工作室预览残留摘要（只读残留标记，不清理）。
//! - [`startup_recovery`]：启动失败页的自救动作（打开数据目录、只重置界面偏好），不依赖 `AppState`。

pub mod bundle;
pub mod cli;
pub mod codes;
pub mod constants;
pub mod env;
// 保存对话框只在图形版里有。
#[cfg(feature = "gui")]
pub mod export;
pub mod export_core;
mod redact;
pub mod startup_recovery;
mod studio_residue;
