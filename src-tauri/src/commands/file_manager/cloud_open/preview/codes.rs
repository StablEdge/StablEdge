//! `stabledge-cloud-preview` 协议的具名错误码，只出现在拒绝响应的 `x-stabledge-error` 头里，
//! 不经 Tauri command 返回。登记见 `docs/error-codes.md` §12。命令侧的
//! `CLOUD_PREVIEW_UNSUPPORTED` 在 `cloud_open::codes`。

/// 方法不是 GET / HEAD（405）。
pub(crate) const CLOUD_PREVIEW_METHOD: &str = "CLOUD_PREVIEW_METHOD";

/// 请求不是来自工作区窗口 webview（主窗口或 `workspace-*`；浏览器标签、插件窗口、Agent 浏览器都拒绝）（403）。
pub(crate) const CLOUD_PREVIEW_FORBIDDEN: &str = "CLOUD_PREVIEW_FORBIDDEN";

/// 路径第一段不是 32 位小写十六进制 token（400）。
pub(crate) const CLOUD_PREVIEW_BAD_TOKEN: &str = "CLOUD_PREVIEW_BAD_TOKEN";

/// token 不存在或已过期、账号已切换、文件已不在或逃出缓存根（404）。
pub(crate) const CLOUD_PREVIEW_NOT_FOUND: &str = "CLOUD_PREVIEW_NOT_FOUND";
