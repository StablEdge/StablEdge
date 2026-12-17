"""Plugin Workspace tool protocol constants."""

from app.plugins.generated_workspace_protocol import ERRORS as _WORKSPACE_ERRORS

PLUGIN_WORKSPACE_TOOL_NAME = "plugin_workspace"

#: 只读查看绑定插件最近失败的 Worker 调用（宿主审计表摘录）；界面与 activation 绑定都可用。
PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION = "worker_errors"
#: 与宿主 `plugin_worker::audit::RECENT_FAILURES_MAX_LIMIT` 一致；宿主也会再夹一次。
PLUGIN_WORKSPACE_WORKER_ERRORS_MAX_LIMIT = 50

#: 不改变插件状态、可与同轮其它只读调用并行的 action。`invoke_action` **不在**其中：
#: 同实例 snapshot 必须按顺序演进，写动作串行是有意设计。
PLUGIN_WORKSPACE_READONLY_ACTIONS: frozenset[str] = frozenset(
    {"get_context", "list", PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION}
)


def _workspace_error(code: str) -> str:
    """错误码必须来自 v2 workspace-bridge registry（`npm run codegen:plugin` 生成）。"""
    if code not in _WORKSPACE_ERRORS:
        raise RuntimeError(f"{code} is not registered in workspace-bridge.registry.json")
    return code


PLUGIN_WORKSPACE_RATE_LIMITED = _workspace_error("PLUGIN_WORKSPACE_RATE_LIMITED")
PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED = _workspace_error("PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED")
PLUGIN_WORKSPACE_BRIDGE_TIMEOUT = _workspace_error("PLUGIN_WORKSPACE_BRIDGE_TIMEOUT")
PLUGIN_WORKSPACE_REQUEST_FAILED = _workspace_error("PLUGIN_WORKSPACE_REQUEST_FAILED")
