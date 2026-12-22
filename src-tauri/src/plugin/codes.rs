//! Host-local plugin error aliases generated from the protocol registry.

#[allow(unused_imports)]
pub use super::generated_protocol::errors::*;

// 插件界面宿主服务（`plugin_host_service_invoke`）的错误码与服务名。工作室预览的判定
// （`workspace/preview_host_service.rs`）与执行（`commands/plugin_host_preview.rs`）共用这一份，
// 与正式路径 `commands/system_metrics.rs` 里的取值一致；预览不新增码。

pub const PLUGIN_HOST_SERVICE_DENIED: &str = "PLUGIN_HOST_SERVICE_DENIED";
pub const PLUGIN_HOST_SERVICE_NOT_FOUND: &str = "PLUGIN_HOST_SERVICE_NOT_FOUND";
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub const PLUGIN_HOST_SERVICE_FAILED: &str = "PLUGIN_HOST_SERVICE_FAILED";
pub const SYSTEM_METRICS_SERVICE_ID: &str = "host.system_metrics";
pub const SYSTEM_METRICS_METHOD_SAMPLE: &str = "sample";
// macOS 采样见 commands/system_metrics_macos.rs（保护清单 §87）。
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub const SYSTEM_METRICS_SAMPLE_FAILED: &str = "SYSTEM_METRICS_SAMPLE_FAILED";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub const SYSTEM_METRICS_UNSUPPORTED: &str = "SYSTEM_METRICS_UNSUPPORTED";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub const SYSTEM_METRICS_UNSUPPORTED_MESSAGE: &str =
    "system metrics are not supported on this platform";

// Q314「接入本对话」卡片（`plugin/thread_activation.rs`、命令 `plugin_thread_activate`、
// 路由 `/secure/plugin/activation/check`）。登记见 `docs/error-codes.md` 插件一节。

/// 插件未安装、未启用，或没有可供 Agent 使用的 Worker 与 Skill（含 Skill 被关闭）。
pub const PLUGIN_ACTIVATION_NOT_ACTIVATABLE: &str = "PLUGIN_ACTIVATION_NOT_ACTIVATABLE";
/// 插件声明了本电脑模式（`dev_unrestricted`）但用户尚未授予；不接入，先去设置授权。
pub const PLUGIN_ACTIVATION_LOCAL_GRANT_REQUIRED: &str = "PLUGIN_ACTIVATION_LOCAL_GRANT_REQUIRED";
/// 对话处于手机放宽档且插件已有 unrestricted 授权：拒绝接入（与 `plugin.toggle` 拦截同口径）。
pub const PLUGIN_ACTIVATION_MOBILE_RELAXED: &str = "PLUGIN_ACTIVATION_MOBILE_RELAXED";

// 0.4.6 插件包裹：从独立插件窗口拖到主窗口（`plugin/window/chip_drag/`、命令
// `plugin_chip_drag_poll` / `_signal`）。登记见 `docs/error-codes.md` §59「插件包裹拖拽」。

/// 宿主读不到可信的系统光标（光标 API 失败、主窗口句柄或几何取不到）；拖拽取消，提示改用按钮。
pub const PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE: &str = "PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE";
/// 拖拽会话超过总时长上限，或已被取消、被新的拖拽取代。
pub const PLUGIN_CHIP_DRAG_SESSION_EXPIRED: &str = "PLUGIN_CHIP_DRAG_SESSION_EXPIRED";
/// 调用方窗口、`instance_id` 或 `drag_id` 与宿主拖拽会话对不上，或参数不合规。
pub const PLUGIN_CHIP_DRAG_SESSION_MISMATCH: &str = "PLUGIN_CHIP_DRAG_SESSION_MISMATCH";
/// 结束（插件 end 或壳页 release）时系统主键仍按着：按伪造的结束处理，取消、不插入。
pub const PLUGIN_CHIP_DRAG_END_REJECTED: &str = "PLUGIN_CHIP_DRAG_END_REJECTED";
