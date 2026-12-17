"""sidecar 侧 IPC 常量兼容入口。

P1-5 Phase 4 起本文件不再包含手写字面量，全部从
``generated_constants.py`` re-export。真相源：
``src-tauri/src/ipc/constants.rs``。

修改常量流程：
1. 改 ``src-tauri/src/ipc/constants.rs``；
2. 运行 ``cargo run --bin codegen_ipc_constants``（或 ``npm run codegen:ipc``）；
3. 提交重新生成的 ``generated_constants.py``。
"""

from .generated_constants import (  # noqa: F401
    AGENT_SSE_EVENT_SKILL_INSTALL_APPROVAL,
    EVENT_NAMES,
    HOST_EVENT_AGENT_STREAM,
    HOST_EVENT_NAMES,
    HOST_EVENT_SIDECAR_FAILED,
    HOST_EVENT_SIDECAR_READY,
    UI_EVENT_AUTH_LOGOUT,
    UI_EVENT_AUTH_TOKEN_UPDATED,
    UI_EVENT_NAMES,
    UI_EVENT_SKILLS_CHANGED,
)
