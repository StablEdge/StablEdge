"""sidecar 侧 IPC 契约常量聚合点。

对应 `docs/工程化落地标准.md` §2.5 的"常量单一定义点"治理：sidecar 端涉及
跨进程 IPC 的字面量（事件名 / 错误码 / Host <-> sidecar 的 HTTP endpoint 名等）
统一登记在本包内，**禁止**在业务模块里散落字面量。

对照表：
- Host Rust：`src-tauri/src/ipc/constants.rs`
- 前端：`src/platform/events.ts`、`src/platform/errorCodes.ts`
- 文档：`docs/events.md`（事件登记册）

当前包内容见 `constants.py`；新增常量的前置条件：
1. 先在 `docs/events.md` 或 `docs/工程化落地标准.md` 登记；
2. 再在本包加常量；
3. 最后落调用点。
"""

from .constants import EVENT_NAMES, HOST_EVENT_NAMES  # noqa: F401
