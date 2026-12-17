//! 插件窗口错误。错误码真源是 bridge registry（`npm run codegen:plugin` 生成），
//! 这里只集中构造 `SerializableError`，命令与内部流程不写字面量。

use crate::commands::error::{SerializableError, SerializableErrorDetails};
use crate::plugin::generated_workspace_protocol::errors as codes;
use crate::plugin::workspace::PluginWorkspaceError;

pub(crate) fn not_declared() -> SerializableError {
    SerializableError::new(codes::PLUGIN_WINDOW_NOT_DECLARED, "插件没有声明这个窗口")
}

pub(crate) fn limit_reached() -> SerializableError {
    SerializableError::new(codes::PLUGIN_WINDOW_LIMIT_REACHED, "插件窗口数量已达上限")
}

pub(crate) fn permission_denied(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_PERMISSION_DENIED,
        format!("没有权限操作插件窗口：{detail}"),
    )
}

pub(crate) fn not_found() -> SerializableError {
    SerializableError::new(codes::PLUGIN_WINDOW_NOT_FOUND, "插件窗口不存在或已关闭")
}

pub(crate) fn layout_not_declared() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_LAYOUT_NOT_DECLARED,
        "窗口没有声明这个布局",
    )
}

pub(crate) fn activation_required() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
        "该操作需要用户刚刚点击或按键触发",
    )
}

pub(crate) fn open_failed(step: &str, error: impl std::fmt::Display) -> SerializableError {
    SerializableError::retryable(
        codes::PLUGIN_WINDOW_OPEN_FAILED,
        format!("插件窗口操作失败（{step}）：{error}"),
    )
}

pub(crate) fn rate_limited() -> SerializableError {
    SerializableError::retryable(codes::PLUGIN_WINDOW_RATE_LIMITED, "调整窗口位置过于频繁")
}

/// 网页窗口的清单内容不合规（运行时兜底；正常情况下安装校验已拒绝）。
pub(crate) fn web_content_invalid(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_WEB_CONTENT_INVALID,
        format!("网页窗口配置无效：{detail}"),
    )
}

/// 网页窗口不支持该操作（标题由宿主写、没有布局与壳页）。
pub(crate) fn web_unsupported(operation: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_WEB_CONTENT_INVALID,
        format!("网页窗口不支持 {operation}"),
    )
}

/// 任意网页窗口（`web_any`）的开发者总开关没开（默认关闭）。
pub(crate) fn web_any_disabled() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_WEB_ANY_DISABLED,
        "任意网页窗口未开启：请在 设置 → 插件 → 开发者 中开启后再试",
    )
}

/// 未登录（登录页、强制改密页、会话已失效）时宿主不打开任何插件窗口（用户 11-18 定）。
pub(crate) fn signed_out() -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WINDOW_SIGNED_OUT,
        "未登录时不能打开插件窗口，请先登录",
    )
}

pub(crate) fn display_not_found() -> SerializableError {
    SerializableError::new(codes::PLUGIN_WINDOW_DISPLAY_NOT_FOUND, "找不到该显示器")
}

/// W4：`surface.post_message` 参数不合法（目标与句柄组合错误、发送方位置不可信等）。
pub(crate) fn message_invalid(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_SURFACE_MESSAGE_INVALID,
        format!("窗口间消息无效：{detail}"),
    )
}

/// W4：消息体序列化后超过上限。
pub(crate) fn message_too_large(actual: usize, limit: usize) -> SerializableError {
    SerializableError::new(codes::PLUGIN_SURFACE_MESSAGE_TOO_LARGE, "窗口间消息过大").with_details(
        SerializableErrorDetails {
            actual_bytes: u64::try_from(actual).ok(),
            limit_bytes: u64::try_from(limit).ok(),
            ..SerializableErrorDetails::default()
        },
    )
}

/// W4：同一插件发消息过于频繁。
pub(crate) fn message_rate_limited() -> SerializableError {
    SerializableError::retryable(
        codes::PLUGIN_SURFACE_MESSAGE_RATE_LIMITED,
        "窗口间消息发送过于频繁",
    )
}

/// 窗口中继：主窗口未就绪、已关、已重载或迟迟不应答（Q459 契约第 10 节第 21 条）。
/// `account.*` 也用它，不回 `status: "unavailable"`（那表示没有数据，不是通路不通）。
pub(crate) fn relay_unavailable() -> SerializableError {
    SerializableError::retryable(
        codes::PLUGIN_AGENT_LITE_UNAVAILABLE,
        "主窗口暂不可用，请稍后再试",
    )
}

/// 窗口中继：调用方、会话或授权不对；与侧栏同一错误码。
pub(crate) fn relay_denied(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WORKSPACE_PERMISSION_DENIED,
        format!("窗口中继没有权限：{detail}"),
    )
}

/// 窗口中继：方法、事件或参数不在中继范围内。
pub(crate) fn relay_invalid(detail: &str) -> SerializableError {
    SerializableError::new(
        codes::PLUGIN_WORKSPACE_INVALID_REQUEST,
        format!("窗口中继请求无效：{detail}"),
    )
}

/// 窗口中继：按窗口会话核授权时的失败。
pub(crate) fn relay_session_error(error: PluginWorkspaceError) -> SerializableError {
    match error {
        PluginWorkspaceError::PermissionDenied | PluginWorkspaceError::Disabled => {
            relay_denied("plugin or session")
        }
        PluginWorkspaceError::SessionExpired => SerializableError::new(
            codes::PLUGIN_WORKSPACE_SESSION_EXPIRED,
            "插件窗口会话已过期",
        ),
        other => SerializableError::retryable(
            codes::PLUGIN_WORKSPACE_REQUEST_FAILED,
            format!("窗口中继失败：{other}"),
        ),
    }
}
