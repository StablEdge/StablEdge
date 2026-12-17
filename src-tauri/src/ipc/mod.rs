//! 宿主侧 IPC 常量与事件命名单一定义点。
//!
//! 对应 `docs/工程化落地标准.md`：
//! - §2.3：所有跨进程/跨窗口 `event` 必须登记名称与 payload 结构；真相源是 `docs/events.md`。
//! - §2.5：业务源码禁止直接写事件名 / 窗口 label 字面量；`AppHandle::emit*` /
//!   `emit_to` / `get_webview_window` / `WebviewWindowBuilder::new` 的首参必须引用
//!   本模块的常量。
//!
//! 对照表：
//! - 前端：`src/platform/events.ts`
//! - sidecar：`python/app/ipc/constants.py`
//! - 文档：`docs/events.md`（事件登记册）
//!
//! 本模块是**数据字典**，不包含业务逻辑；加入新常量的前置条件：
//! 1. 先在 `docs/events.md` 登记（事件）或在 `docs/工程化落地标准.md §7.1`（窗口）确认；
//! 2. 再在本模块加常量；
//! 3. 最后落 emit/get 调用点。

pub mod constants;
pub mod payloads;
/// 宿主 ↔ sidecar 私有管道的帧、流控、消息字段常量（codegen 只生成 Python）。
pub mod sidecar_pipe;
/// 私有管道与出口中继的错误码（codegen 生成 Python 和 TS）。
pub mod sidecar_pipe_codes;
/// 管道上转发 sidecar HTTP 接口的 `http` 方法（codegen 只生成 Python）。
pub mod sidecar_pipe_http;
/// 私有管道的握手、组件就绪、请求附件常量（codegen 只生成 Python）。
pub mod sidecar_pipe_session;
pub mod sidecar_pipe_upstream;
