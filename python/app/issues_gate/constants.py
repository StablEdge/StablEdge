"""间接执行守门的常量：错误码、宿主路由、动作类别与工具归类。

动作类别取值与宿主 ``issues::indirect_gate`` 的 ``ACTION_*`` 一致；错误码与
``issues::codes::ISSUE_INDIRECT_EXEC_DENIED`` 一致（``docs/error-codes.md`` 登记）。
"""

from __future__ import annotations

from app.agent.services.tool_protocol import BROWSER_TOOL, TERMINAL_TOOL
from app.task_builder.constants import (
    OP_GRAPH_ADD_NODE,
    OP_GRAPH_CONNECT,
    OP_GRAPH_RUN_TASK,
    OP_GRAPH_SET_TASK_META,
    OP_GRAPH_UPDATE_NODE_CONFIG,
    OP_TASK_NEW,
    OP_TASK_OPEN,
)
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME
from app.tools.shell_schema import TERMINAL_ACTION_EXECUTE
from app.tools.web_research_constants import FETCH_PAGE_TOOL_NAME, WEB_SEARCH_TOOL_NAME

#: 受约束会话被拒，或 sidecar 问不到宿主（网络错误、超时、非 2xx、回包不认识）时的拒绝码。
ISSUE_INDIRECT_EXEC_DENIED = "ISSUE_INDIRECT_EXEC_DENIED"

EXEC_GATE_ROUTE = "/secure/issue/exec-gate"
#: 单次询问的读超时；与宿主 ``issues::gate_read::SIDECAR_EXEC_GATE_TIMEOUT`` 同值，宿主判定最坏等锁 3.8s 小于它。
#: 超时按拒绝处理（重试与总预算见 ``transport_constants``）。
EXEC_GATE_TIMEOUT_SECONDS = 5.0

ACTION_TASK_GRAPH = "task_graph"
#: 插件 Worker 与会驱动插件 iframe 的 ``plugin_workspace.invoke_action``：iframe 收到动作后能经桥再调
#: Worker，trusted / unrestricted 档的 Worker 与本机用户同权限，绕开整条分档。
ACTION_PLUGIN_WORKER = "plugin_worker"
#: ``terminal(action=execute, script_path=...)``：宿主 ``guard_shell`` 只拿到「解释器 + 脚本路径」，读不到脚本
#: 内容，脚本里的推送 / 外发不会被分档。脚本文件在判定与执行之间可被改写，内容判定做不可靠，受约束会话直接拒。
ACTION_SCRIPT_PATH = "script_path"

#: 能建 / 改 / 定时 / 运行任务图的工具：图里能带脚本节点、代码节点、agent 节点，
#: 运行与定时触发都不带会话上下文，等于绕开 shell 分档。只读与删除类（snapshot、
#: run_result、task_list、remove_node、disconnect）不在内。
TASK_GRAPH_EXEC_TOOLS: frozenset[str] = frozenset(
    {
        OP_GRAPH_ADD_NODE,
        OP_GRAPH_UPDATE_NODE_CONFIG,
        OP_GRAPH_CONNECT,
        OP_GRAPH_SET_TASK_META,
        OP_GRAPH_RUN_TASK,
        OP_TASK_NEW,
        OP_TASK_OPEN,
    }
)

#: 与 ``plugin_worker_tool.PLUGIN_WORKER_TOOL_NAME`` 同值；那个模块导入时会拉起宿主代理与配置，这里只比较名字。
PLUGIN_WORKER_TOOL_NAME = "plugin_worker"

#: 整个工具都属于间接执行：工具名 → 动作类别。
WHOLE_TOOL_ACTIONS: dict[str, str] = {
    **{name: ACTION_TASK_GRAPH for name in TASK_GRAPH_EXEC_TOOLS},
    PLUGIN_WORKER_TOOL_NAME: ACTION_PLUGIN_WORKER,
}

#: 只有部分 action 属于间接执行的工具：(工具名, action) → 动作类别。工具本身留在列表里，只在调用层拦。
PLUGIN_WORKSPACE_INVOKE_ACTION = "invoke_action"
ACTION_SCOPED_ACTIONS: dict[tuple[str, str], str] = {
    (PLUGIN_WORKSPACE_TOOL_NAME, PLUGIN_WORKSPACE_INVOKE_ACTION): ACTION_PLUGIN_WORKER,
}

#: 某个参数非空时才属于间接执行：(工具名, action) → (参数名, 动作类别)。只在调用层拦。
TERMINAL_SCRIPT_FIELD = "script_path"
ARG_SCOPED_ACTIONS: dict[tuple[str, str], tuple[str, str]] = {
    (TERMINAL_TOOL, TERMINAL_ACTION_EXECUTE): (TERMINAL_SCRIPT_FIELD, ACTION_SCRIPT_PATH),
}

#: 宿主回包字段。
FIELD_ALLOWED = "allowed"
FIELD_CODE = "code"
FIELD_MESSAGE = "message"

UNREACHABLE_DETAIL = "issues gate 不可达，无法确认会话是否受任务约束"
TIMEOUT_DETAIL = "宿主判定超时（可能任务库忙），无法确认会话是否受任务约束，未执行，可稍后重试"
STORE_BUSY_DETAIL = "任务库忙，暂时无法确认会话是否受任务约束，未执行，可稍后重试"
DENIED_HINT = "受任务约束的会话不能间接执行脚本或代码"

# ---- 外部任务执行封顶（Q315，``app.issues_gate.exec_cap``） ----

#: 与宿主 ``issues::codes::ISSUE_EXEC_CAP_DENIED`` 同值（``docs/error-codes.md`` 登记）。
ISSUE_EXEC_CAP_DENIED = "ISSUE_EXEC_CAP_DENIED"

#: 执行类别，与宿主 ``issues::exec_cap::ExecCategory::as_str`` 同值（宿主 exec-gate 的 action 取值）。
EXEC_CAP_CATEGORY_ONESHOT = "oneshot"
EXEC_CAP_CATEGORY_PERSISTENT = "persistent"
EXEC_CAP_CATEGORY_REMOTE = "remote"
EXEC_CAP_CATEGORY_TERMINAL_WRITE = "terminal_write"
EXEC_CAP_CATEGORY_SCRIPT_PATH = "script_path"
EXEC_CAP_CATEGORY_SKILL_SCRIPT = "skill_script"
EXEC_CAP_CATEGORY_BROWSER = "browser"
EXEC_CAP_CATEGORY_WEB_FETCH = "web_fetch"
EXEC_CAP_CATEGORY_WEB_SEARCH = "web_search"
EXEC_CAP_CATEGORY_PLUGIN_WORKER = "plugin_worker"
EXEC_CAP_CATEGORY_PLUGIN_WORKSPACE = "plugin_workspace"
EXEC_CAP_CATEGORY_TASK_GRAPH = "task_graph"
EXEC_CAP_CATEGORY_MCP_CALL = "mcp_call"
EXEC_CAP_CATEGORY_CODE_RUN = "code_run"
#: Q359：Agent 安装 CLI（``/secure/cli/install/commit`` 会真的执行安装器）；宿主在 commit 里封顶，sidecar 只镜像取值。
EXEC_CAP_CATEGORY_CLI_INSTALL = "cli_install"

#: 全部类别（顺序同宿主 ``ExecCategory::ALL``）。
EXEC_CAP_CATEGORIES: tuple[str, ...] = (
    EXEC_CAP_CATEGORY_ONESHOT,
    EXEC_CAP_CATEGORY_PERSISTENT,
    EXEC_CAP_CATEGORY_REMOTE,
    EXEC_CAP_CATEGORY_TERMINAL_WRITE,
    EXEC_CAP_CATEGORY_SCRIPT_PATH,
    EXEC_CAP_CATEGORY_SKILL_SCRIPT,
    EXEC_CAP_CATEGORY_BROWSER,
    EXEC_CAP_CATEGORY_WEB_FETCH,
    EXEC_CAP_CATEGORY_WEB_SEARCH,
    EXEC_CAP_CATEGORY_PLUGIN_WORKER,
    EXEC_CAP_CATEGORY_PLUGIN_WORKSPACE,
    EXEC_CAP_CATEGORY_TASK_GRAPH,
    EXEC_CAP_CATEGORY_MCP_CALL,
    EXEC_CAP_CATEGORY_CODE_RUN,
    EXEC_CAP_CATEGORY_CLI_INSTALL,
)

#: 整个工具都属于受封顶约束的执行：工具名 → 类别。MCP 工具按前缀 ``mcp__`` 另判。
CAP_WHOLE_TOOL_CATEGORIES: dict[str, str] = {
    BROWSER_TOOL: EXEC_CAP_CATEGORY_BROWSER,
    FETCH_PAGE_TOOL_NAME: EXEC_CAP_CATEGORY_WEB_FETCH,
    WEB_SEARCH_TOOL_NAME: EXEC_CAP_CATEGORY_WEB_SEARCH,
    PLUGIN_WORKER_TOOL_NAME: EXEC_CAP_CATEGORY_PLUGIN_WORKER,
    **{name: EXEC_CAP_CATEGORY_TASK_GRAPH for name in TASK_GRAPH_EXEC_TOOLS},
}

CAP_UNREACHABLE_DETAIL = "宿主不可达，无法确认会话是不是外部任务会话，未执行"
CAP_TIMEOUT_DETAIL = "宿主判定超时（可能任务库忙），无法确认会话是不是外部任务会话，未执行，可稍后重试"
CAP_STORE_BUSY_DETAIL = "任务库忙，暂时无法确认会话是不是外部任务会话，未执行，可稍后重试"
CAP_DENIED_HINT = "外部任务会话不在本机执行命令；如需执行，请本人在任务详情页点「放开」"
