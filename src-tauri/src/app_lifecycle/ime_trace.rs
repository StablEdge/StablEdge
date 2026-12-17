//! 输入法候选框锚点（WebView2 父窗口位置通知 / 焦点交还）的取证日志。
//!
//! 为什么单列：这条链路没有真机验收过，出问题时要能从 host.log 里一次捞全「哪次 Focused(true)
//! 命中、焦点何时交还、MoveFocus 结果、哪个 WebView 何时真正获焦、通知了哪些 WebView、每次结果」。
//! 前端重锚（`src/features/ime-anchor/`）的记录经 `app_frontend_log` 写进同一个 host.log、同一前缀。
//!
//! 所有记录行首带 [`IME_TRACE_PREFIX`]，级别由 [`IME_TRACE_AT_INFO`] 决定：默认 debug（发布版不落盘，
//! 免得每次切窗口都写一串）；真机取证时把它与前端 `IME_ANCHOR_TRACE_AT_INFO`
//! （`src/features/ime-anchor/constants.ts`）一起改成 `true` 重新打包，或不改代码、启动前设环境变量
//! `RUST_LOG=stabledge::webview_position=debug,stabledge::webview_focus=debug,renderer_trace=debug`。
//! 失败（通知、交还焦点、排任务）一律走 [`ime_warn!`]，按 warn 落盘，不受开关影响。

/// 取证日志统一前缀，在 host.log 里按它检索。
pub(super) const IME_TRACE_PREFIX: &str = "[ime-anchor]";

/// `true`：取证日志按 info 落盘（发布版也可见）；`false`：按 debug。交付保持 `false`。
pub(super) const IME_TRACE_AT_INFO: bool = false;

/// 记一条输入法锚点取证日志：`ime_trace!(TARGET, "消息"; 字段 = 值, ...)`。
macro_rules! ime_trace {
    ($target:expr, $msg:literal $(; $($field:tt)+)?) => {
        if $crate::app_lifecycle::ime_trace::IME_TRACE_AT_INFO {
            tracing::info!(
                target: $target,
                $($($field)+,)?
                "{} {}",
                $crate::app_lifecycle::ime_trace::IME_TRACE_PREFIX,
                $msg
            );
        } else {
            tracing::debug!(
                target: $target,
                $($($field)+,)?
                "{} {}",
                $crate::app_lifecycle::ime_trace::IME_TRACE_PREFIX,
                $msg
            );
        }
    };
}

/// 记一条输入法锚点链路上的失败（warn，发布版可见）：用法同 [`ime_trace!`]。
macro_rules! ime_warn {
    ($target:expr, $msg:literal $(; $($field:tt)+)?) => {
        tracing::warn!(
            target: $target,
            $($($field)+,)?
            "{} {}",
            $crate::app_lifecycle::ime_trace::IME_TRACE_PREFIX,
            $msg
        )
    };
}
