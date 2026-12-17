//! 宿主层常量（方案 C 第 1a 步）。

/// 应用标识（目录命名、单实例、钥匙串条目的真相源）；随构建形态取 `flavor::APP_IDENTIFIER`
/// （团队版 `tauri.conf.json` / Me `tauri.me.conf.json` 的 `identifier`），由 `constants_tests`
/// 解析对应配置文件守住。终端宿主没有 tauri 配置，只能读这里。
pub const APP_IDENTIFIER: &str = crate::flavor::APP_IDENTIFIER;

/// 每个事件订阅自带的广播缓冲条数；订阅方落后超过它时收到 `Lagged`。
pub const HOST_SUBSCRIPTION_CAPACITY: usize = 1024;

/// 宿主上下文尚未注册时的报错（沿用原 `agent_browser::app_handle` 的文案，行为不变）。
pub const HOST_NOT_REGISTERED: &str = "Agent browser host app handle is not registered";

/// `AppState` 尚未就绪就调 `state()` 时的 panic 前缀（与 tauri `Manager::state` 同文，后接类型名）。
pub const STATE_BEFORE_MANAGE: &str = "state() called before manage() for";

/// 进程内事件：请求纯终端宿主体面退出（`host.shutdown`）。只走 `EmitTarget::Bridge`，不进 webview，
/// 也不在前端 IPC 常量里。
pub const HOST_SHUTDOWN_REQUESTED: &str = "host://shutdown-requested";

/// 宿主层日志 target。
pub const HOST_LOG_TARGET: &str = "stabledge::host";
