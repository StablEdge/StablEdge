//! Workspace 路由常量：iframe CSP 与 `invoke_action` 生效等待窗口。

use std::time::Duration;

// Workspace iframe CSP：`img-src` 放行 `https:` 以便 Markdown/笔记渲染外链图。
// 安装含 Workspace 的插件时，前端确认 UI 必须展示并勾选风险提示（隐私/追踪像素）。
// 仍禁止 `http:` 与任意 `script-src` 外联，避免放宽到可执行网络面。
//
// `connect-src 'self'`：让插件用 `fetch()` 读回自己 session 下任意类型的 blob
// （JSON / 文本 / PDF 等，不再只有 `<img>` 能显示的图片）。安全前提是 iframe
// 落在独立的 plugin UI 端口，该端口的路由表只有资产一条
// （`crate::security::server::GatewayPorts`）——若插件 UI 与 `/secure/*` 同端口，
// `'self'` 会让插件 JS 直接打无 token 校验的 `/secure/shell/execute` 等路由。
// 发出去时 plugin UI 端口的路由层会在每个 `'self'` 旁边写明本端口的源
// （`security::server::plugin_ui::csp_with_origin`，WebKitGTK 的 sandbox iframe 要它）。
pub(super) const PLUGIN_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'; media-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
/// `invoke_action` 之后等待插件 `context.publish` 抬高 snapshot version 的窗口。
/// 原 80 × 25ms = 2s 只按“插件同步处理、立刻 publish”标定；插件常见的 debounce
/// （1–3s）+ 渲染 + publish 往返一旦超过 2s，每一条 invoke 都被判未生效。8s 覆盖
/// 常见 debounce 且仍明显短于 Sidecar 的 HTTP 超时（`security_proxy/plugin.py`
/// 的 invoke_action 超时必须大于本窗口）。轮询间隔加大到 50ms 降低读锁争用。
pub(super) const ACTION_APPLY_POLL_INTERVAL: Duration = Duration::from_millis(50);
pub(super) const ACTION_APPLY_POLL_ATTEMPTS: usize = 160;
/// 总生效窗口（供错误体 `details.applyWindowMs` 与测试引用）。
pub(super) const ACTION_APPLY_WINDOW: Duration = Duration::from_millis(
    ACTION_APPLY_POLL_INTERVAL.as_millis() as u64 * ACTION_APPLY_POLL_ATTEMPTS as u64,
);
