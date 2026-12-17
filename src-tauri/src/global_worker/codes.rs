//! Worker JSON-RPC 传输层错误码。
//!
//! 这些码通过 `Result<_, String>` 一路上抛，命令层（`commands::plugins::workers`）
//! 按首个 [`ERROR_DETAIL_SEPARATOR`] 切分：码本身成为 `SerializableError.code`，
//! 全文留在 `message`。插件 UI 按 `error.code` 分支，所以每个码都要能单独指向
//! 一种可排查的故障；`CODE:detail` 形式的 detail 只允许附带 Worker 自己写到
//! stderr 的内容，不带宿主路径。

/// Worker 进程在应答前关闭了 stdout（通常是启动即崩或主动退出）。
/// detail 段是该进程 stderr 的尾部，供作者直接看到崩溃原因。
pub const PLUGIN_WORKER_EXITED: &str = "PLUGIN_WORKER_EXITED";
/// 帧不是合法 JSON-RPC 2.0 响应，或响应缺少 `result`/`error`。
pub const PLUGIN_WORKER_INVALID_RESPONSE: &str = "PLUGIN_WORKER_INVALID_RESPONSE";
/// Worker 主动发来的 host 请求不是合法 JSON-RPC 2.0 请求。
pub const PLUGIN_WORKER_INVALID_REQUEST: &str = "PLUGIN_WORKER_INVALID_REQUEST";
/// 响应的 `jsonrpc` 字段不是 `2.0`。
pub const PLUGIN_WORKER_RESPONSE_MISMATCH: &str = "PLUGIN_WORKER_RESPONSE_MISMATCH";
/// 请求或响应超过单帧上限；帧边界完整时只拒绝当前调用。
pub const PLUGIN_WORKER_FRAME_TOO_LARGE: &str = "PLUGIN_WORKER_FRAME_TOO_LARGE";
/// 在超时内没有收到匹配的响应，但随后的 `worker.health` 探测有应答：
/// Worker 只是慢，进程保留，迟到的应答按 id 跳过。
pub const PLUGIN_WORKER_TIMEOUT: &str = "PLUGIN_WORKER_TIMEOUT";
/// 调用超时且随后的 [`LIVENESS_TIMEOUT_MS`] 内 `worker.health` 也无应答：事件循环
/// 已冻死（典型是沙箱内永不返回的同步系统调用）。Host 终止进程，下一次调用按
/// 崩溃计入预算并重拉。
pub const PLUGIN_WORKER_UNRESPONSIVE: &str = "PLUGIN_WORKER_UNRESPONSIVE";
/// 超时后活性探测的等待上限。
pub const LIVENESS_TIMEOUT_MS: u64 = 3_000;
/// 往 Worker 管道写入或读取失败（管道已断）。detail 段是 OS 错误文本。
pub const PLUGIN_WORKER_IO: &str = "PLUGIN_WORKER_IO";
/// Worker 以 JSON-RPC error 应答；detail 段为 `code:message:data`。
pub const PLUGIN_WORKER_REMOTE_ERROR: &str = "PLUGIN_WORKER_REMOTE_ERROR";
/// `worker.initialize` 的应答缺少必填字段或与请求身份不符。
pub const PLUGIN_WORKER_HANDSHAKE_INVALID: &str = "PLUGIN_WORKER_HANDSHAKE_INVALID";
/// 同一 Worker 在 [`CRASH_WINDOW_SECS`] 内退出达到 [`CRASH_BUDGET`] 次。
/// detail 段是最后一次退出时的 stderr 尾部；同一个死进程只计一次。插件停用 / 卸载 / 重装、
/// 全局服务设为启用会清零计数；`worker.cancel` 的普通 stop 不清。
pub const PLUGIN_WORKER_QUARANTINED: &str = "PLUGIN_WORKER_QUARANTINED";

/// 崩溃预算窗口：只统计最近这段时间内的退出。
pub const CRASH_WINDOW_SECS: u64 = 300;
/// 窗口内允许的退出次数；达到即隔离，不再重拉。
pub const CRASH_BUDGET: usize = 3;
/// 第 n 次崩溃后重拉前的退避基数（指数增长：250 / 500 ms）。
pub const CRASH_BACKOFF_BASE_MS: u64 = 250;

/// `CODE:detail` 中 code 与 detail 的分隔符；命令层按首个冒号切分。
pub const ERROR_DETAIL_SEPARATOR: char = ':';
