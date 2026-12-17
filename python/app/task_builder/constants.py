"""Task Builder 单域常量。"""

# 完整测试可能包含默认 900 秒 agent 节点；RPC 外层须留收尾余量。
TASK_GRAPH_OPERATION_TIMEOUT_SECONDS = 1200

OP_GRAPH_SNAPSHOT = "graph_snapshot"
OP_GRAPH_ADD_NODE = "graph_add_node"
OP_GRAPH_REMOVE_NODE = "graph_remove_node"
OP_GRAPH_UPDATE_NODE_CONFIG = "graph_update_node_config"
OP_GRAPH_CONNECT = "graph_connect"
OP_GRAPH_DISCONNECT = "graph_disconnect"
OP_GRAPH_SET_TASK_META = "graph_set_task_meta"
OP_GRAPH_RUN_TASK = "graph_run_task"
OP_GRAPH_RUN_RESULT = "graph_run_result"
# 仅对话页任务档（一个会话管理多个任务）；任务画布只编辑已打开的那一个任务。
OP_TASK_LIST = "task_list"
OP_TASK_NEW = "task_new"
OP_TASK_OPEN = "task_open"
# 多任务工具只对对话页任务档（task_builder_context.multi_task）开放；任务画布内的
# builder 只编辑已打开的那一个任务。一条 thread 只属于一个面，工具指纹不随轮次漂移。
TASK_BUILDER_MULTI_TASK_TOOLS = frozenset({OP_TASK_LIST, OP_TASK_NEW, OP_TASK_OPEN})
# Task Builder 专属工具面：普通对话反向不可见，builder 也只能看到本集合（裁决在 mode_policy）。
TASK_BUILDER_ONLY_TOOLS = (
    frozenset(
        {
            OP_GRAPH_SNAPSHOT,
            OP_GRAPH_ADD_NODE,
            OP_GRAPH_REMOVE_NODE,
            OP_GRAPH_UPDATE_NODE_CONFIG,
            OP_GRAPH_CONNECT,
            OP_GRAPH_DISCONNECT,
            OP_GRAPH_SET_TASK_META,
            OP_GRAPH_RUN_TASK,
            OP_GRAPH_RUN_RESULT,
        }
    )
    | TASK_BUILDER_MULTI_TASK_TOOLS
)


def is_multi_task_builder(context: dict | None) -> bool:
    """本轮 builder 是否可在一个会话里管理多个任务（对话页任务档）。"""
    return bool((context or {}).get("multi_task"))


SHELL_POLICY_AUTO = "auto"
SHELL_POLICY_ONCE = "once"
SHELL_POLICY_ALWAYS = "always"
SHELL_POLICIES = frozenset(
    {
        SHELL_POLICY_AUTO,
        SHELL_POLICY_ONCE,
        SHELL_POLICY_ALWAYS,
    }
)
DEFAULT_SHELL_POLICY = SHELL_POLICY_ALWAYS

TASK_BUILDER_SHELL_TOOLS = frozenset(
    {
        "terminal",
        # 仅用于恢复历史未完成调用；模型注册不再包含这些旧名。
        "shell_execute",
        "shell_wait",
        "shell_read",
        "shell_write",
        "shell_kill",
    }
)


def normalize_shell_policy(value: str | None) -> str:
    """未知策略按最严格的 always 回落。"""
    return value if value in SHELL_POLICIES else DEFAULT_SHELL_POLICY


def normalize_optional_shell_policy(value: str | None) -> str | None:
    """请求里没带档位（对话页任务档）保持「未设置」，交回通用安全确认；带了才按档位归一。"""
    return normalize_shell_policy(value) if value else None


def shell_policy_requires_approval(value: str | None) -> bool:
    """auto 免模型层确认；once / always 均须进入后端审批管理器。"""
    return normalize_shell_policy(value) != SHELL_POLICY_AUTO


def shell_policy_allows_session(value: str | None) -> bool:
    """仅 once 可写入 thread 级 session approval。"""
    return normalize_shell_policy(value) == SHELL_POLICY_ONCE
