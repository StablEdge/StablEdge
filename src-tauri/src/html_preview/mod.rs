//! HTML 脚本预览（0.4.5）：让编辑器和对话预览窗里的 HTML 能直接跑 JS。
//!
//! 内嵌预览原来是 `srcdoc` iframe，继承主窗口 CSP（`script-src 'self'`），sandbox 也不给
//! `allow-scripts`，所以动画、canvas、CDN 上的图表库都跑不起来。现在改成：Security Gateway
//! 再绑一个**只服务 HTML 预览**的回环端口（[`crate::security::server::GatewayPorts::html_preview`]），
//! iframe 指向 `http://127.0.0.1:<端口>/html-preview/<令牌>/<文件名>`。
//!
//! # 安全模型
//!
//! | 页面想做的事 | 结果 | 靠什么 |
//! |---|---|---|
//! | 碰宿主 DOM、`__TAURI__`、IPC | 不行 | 与主窗口不同源；能力配置不含该源；CSP 不放行 `ipc:` |
//! | 读本机文件 | 只限入口文件所在目录及子目录、[`constants::SERVED_EXTENSIONS`] 里的类型 | [`scope`] |
//! | 打 Security Gateway 主端口、插件 UI 端口、本机服务 | 不行 | 端口不同；CSP 任何档位都不放行 `http:` |
//! | 联网 | 按 [`HtmlPreviewNetwork`] 三档 | [`csp`] |
//! | 弹窗、跳顶层、下载、`alert` | 不行 | 前端 iframe sandbox 不给对应 token |
//! | 摄像头、麦克风、定位、读剪贴板 | 不行 | iframe 不给 `allow` + `Permissions-Policy` |
//! | DNS rebinding | 不行 | 只认 `Host: 127.0.0.1:<端口>`（[`serve::host_allowed`]） |
//!
//! 端口上只有 [`constants::HTML_PREVIEW_ASSET_ROUTE`] 一条路由（装配见
//! `security/server/html_preview.rs`）。往那里加任何 `/secure/*` 路由都等于把它暴露给页面 JS，禁止。
//!
//! # 桥脚本
//!
//! 入口页里注入 `bridge.js`（[`inject`]），负责滚动上报与恢复、资源加载失败上报、评论时冻结
//! （序列化当前 DOM，交给宿主放进静态 iframe 给注释层用）。消息协议写在 `bridge.js` 文件头。

pub(crate) mod constants;
mod csp;
mod inject;
pub(crate) mod scope;
pub(crate) mod serve;
pub(crate) mod session;

#[cfg(test)]
mod tests;

#[cfg(feature = "gui")]
pub use constants::{HTML_PREVIEW_NOT_HTML, HTML_PREVIEW_PATH_DENIED, HTML_PREVIEW_UNAVAILABLE};
pub(crate) use session::sessions;
#[cfg(feature = "gui")]
pub use session::HtmlPreviewNetwork;
