//! sidecar 域错误码常量真源（P7-7 PR-G 拆分）。
//!
//! 这些 code 值与 `command-policy.json` / `errorCodes.ts` 协议契约一致；
//! 任何重命名都属于跨进程 wire shape 变更。

pub const BINARY_NOT_FOUND: &str = "SIDECAR_BINARY_NOT_FOUND";
pub const PYTHON_NOT_FOUND: &str = "SIDECAR_PYTHON_NOT_FOUND";
pub const SPAWN_FAILED: &str = "SIDECAR_SPAWN_FAILED";
pub const STDOUT_CAPTURE_FAILED: &str = "SIDECAR_STDOUT_CAPTURE_FAILED";
/// 握手（`hello` → `ready`）完成前管道就断了：sidecar 启动途中退出或崩溃。
pub const STARTUP_PIPE_CLOSED: &str = "SIDECAR_STARTUP_PIPE_CLOSED";
// 握手超时 / 协议版本不一致：真源在管道协议常量（替代原来的端口行与 `/health` 轮询）。
pub use crate::ipc::sidecar_pipe_codes::{HELLO_TIMEOUT, PROTOCOL_MISMATCH, READY_TIMEOUT};
pub const SECURITY_PORT_EXHAUSTED: &str = "SECURITY_PORT_EXHAUSTED";
pub const SECURITY_SERVER_BIND_FAILED: &str = "SECURITY_SERVER_BIND_FAILED";

// --- 启动观测码（非错误码 / 非 wire 契约）---
// 仅用于 `manager.rs` 的 tracing 里程碑日志，量化 sidecar 启动各段耗时
// （见 `docs/fix&optimize/稳定性优化方案.md` ③、`项目优化需求.md` 第一项）。
// 与上方错误码不同，这些值不进 `command-policy.json` / `errorCodes.ts`，
// 不作为前端可消费的错误标识；重命名不构成 wire shape 变更。
pub const STARTUP_SPAWN: &str = "SIDECAR_STARTUP_SPAWN";
pub const STARTUP_READY: &str = "SIDECAR_STARTUP_READY";

// --- 运行期观测码（11-23 加固 B1；同上，只进 tracing，不是 wire 契约）---
/// sidecar 不是被宿主停掉、而是自己退出（崩溃 / 被外部结束），这一代已撤下。
pub const EXITED_UNEXPECTEDLY: &str = "SIDECAR_EXITED_UNEXPECTEDLY";
/// 连续几次心跳没回 `pong`：进程还在但已卡死，宿主杀掉它并按意外退出处理（0.4.7 管道心跳）。
pub const UNRESPONSIVE: &str = "SIDECAR_UNRESPONSIVE";
