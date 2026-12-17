"""自研图执行器的常量（单一真源）。

对齐稿：``.scratch-review/047-no-langgraph/对齐稿.md`` §3～§7。

兼容键名（``GRAPH_RUN_NAME``、``METADATA_NODE_KEY`` 等）沿用 LangGraph 的取值：黄金文件、节点 config
和事件总线的测试替身都按这些值写，改值要和它们一起改。
"""

from __future__ import annotations

from typing import Final

# ---------------------------------------------------------------------------
# 图的起止哨兵（取值同 langgraph.graph.START / END，黄金文件里的节点名按它写）
# ---------------------------------------------------------------------------
START: Final = "__start__"
END: Final = "__end__"

# ---------------------------------------------------------------------------
# 沿用 LangGraph 取值的事件 / metadata 键名
# ---------------------------------------------------------------------------
#: 根 run 的名字（黄金文件和 LC 事件替身里根 run 的 ``name``）。
GRAPH_RUN_NAME: Final = "LangGraph"
#: 节点 config 的 metadata 键：当前节点名。
METADATA_NODE_KEY: Final = "langgraph_node"
#: 节点 config 的 metadata 键：步数（从 1 开始，一个节点算一步）。
METADATA_STEP_KEY: Final = "langgraph_step"
#: 旧版执行器写进 ``configurable`` 的本轮运行期键前缀（LangGraph 的 ``__pregel_*``、过渡期适配层的
#: ``__se_runtime_*``）。现在没有写入方，``detached_context`` 仍按它过滤，防着外部传入的 config 带进来。
RUNTIME_KEY_PREFIXES: Final = ("__pregel_", "__se_runtime_")

# ---------------------------------------------------------------------------
# config 键
# ---------------------------------------------------------------------------
CONFIG_KEY_CONFIGURABLE: Final = "configurable"
CONFIG_KEY_METADATA: Final = "metadata"
CONFIG_KEY_RECURSION_LIMIT: Final = "recursion_limit"
CONFIG_KEY_RUN_ID: Final = "run_id"
CONFIGURABLE_THREAD_ID: Final = "thread_id"

# ---------------------------------------------------------------------------
# messages reducer
# ---------------------------------------------------------------------------
#: ``RemoveMessage(id=REMOVE_ALL_MESSAGES)`` 清空历史；与 LangGraph 同值，旧检查点里的写法照认。
REMOVE_ALL_MESSAGES: Final = "__remove_all__"
STATE_KEY_MESSAGES: Final = "messages"

# ---------------------------------------------------------------------------
# 递归上限（数值与 rel/046-2 相同，只是改成具名常量）
# ---------------------------------------------------------------------------
#: 调用方没给 ``recursion_limit`` 时的默认值（同 langgraph ``DEFAULT_RECURSION_LIMIT``；config 合并时
#: 只有不等于它的值才覆盖前面的值）。
DEFAULT_RECURSION_LIMIT: Final = 10007
#: 主图：沿用 ``api/agent/deps.py`` 的 ``GRAPH_RECURSION_LIMIT``，此处不重复定义。
#: fork skill 的子图（原 ``graph.py`` 里的字面量 128）。
FORK_RECURSION_LIMIT: Final = 128
#: 子代理 / 团队成员：真源是 ``app.tools.delegate_contracts.subagent_recursion_limit``，此处不重复定义。

# ---------------------------------------------------------------------------
# 图 id（只用于日志和事件，不参与路由）
# ---------------------------------------------------------------------------
#: 子代理、团队成员等带 prompt 管线的子图直接用管线名（``subagent`` / ``team`` …）作 graph id。
GRAPH_ID_PRIMARY: Final = "primary"
GRAPH_ID_FORK: Final = "fork"

# ---------------------------------------------------------------------------
# 纯 JSON 格式的 schema 标识（为迁 Rust 预留，改形状必须升版本号）
# ---------------------------------------------------------------------------
SCHEMA_GRAPH_SPEC: Final = "se.graph_spec/1"
SCHEMA_RUN_STATE: Final = "se.run_state/1"
SCHEMA_RUN_EVENT: Final = "se.run_event/1"
SCHEMA_MESSAGE: Final = "se.msg/1"
#: 子代理检查点顶层版本键（旧版本按白名单取键，会忽略它）。
CHECKPOINT_SCHEMA_KEY: Final = "checkpoint_schema"
CHECKPOINT_SCHEMA_VERSION: Final = 1
