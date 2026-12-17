"""Per-request agent context for sidecar tool calls.

设计点：

- thread / turn / stream / tool-call 都是 `ContextVar`，asyncio task 之间天
  然隔离，多个并发请求不会互相覆盖（旧 `config.current_thread_id` 是普通属性，
  并发场景下后到的请求会污染前一个请求的工具拿到的 tid）。
- 默认值 `None`：消费点写 `current_thread_id.get() or "default"` /
  `current_thread_id.get() or None`，保留旧"未设置即兜底"行为。
- 请求级变量仅由路由入口设置；tool-call 变量仅由 tool node 在单次执行期间设置。
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar, Token
from typing import Literal, NamedTuple, NotRequired, TypedDict


class PluginBinding(TypedDict):
    kind: Literal["surface", "activation"]
    instance_id: str
    plugin_id: str
    plugin_version: str
    workspace_id: NotRequired[str | None]
    snapshot_version: NotRequired[int | None]
    skill_name: str


current_thread_id: ContextVar[str | None] = ContextVar(
    "sidecar_current_thread_id",
    default=None,
)

current_turn_id: ContextVar[str | None] = ContextVar(
    "sidecar_current_turn_id",
    default=None,
)

current_agent_iteration: ContextVar[int] = ContextVar(
    "sidecar_current_agent_iteration",
    default=0,
)

current_stream_id: ContextVar[str | None] = ContextVar(
    "sidecar_current_stream_id",
    default=None,
)

current_tool_call_id: ContextVar[str | None] = ContextVar(
    "sidecar_current_tool_call_id",
    default=None,
)

# agent 浏览器的隔离键。缺省 `None` 表示回落 `current_thread_id`（父会话自己用）。
#
# 为什么不直接复用 `current_thread_id`：浏览器会话按这个键分 profile 目录和进程，
# 而并发子代理必须各用一个，否则互相导航掉对方的标签。但 `current_thread_id` 同时
# 还决定 artifact / 生成图片的落盘路径与可观测性 key，跟着改会让子代理的产物跑到
# 别的目录去。所以只给浏览器单开一个键。
current_browser_scope: ContextVar[str | None] = ContextVar(
    "sidecar_current_browser_scope",
    default=None,
)

# 文件与终端工具发给 Security Gateway 的作用域 id。缺省回落 `current_thread_id`；
# 隔离工作树里的 operator 换成宿主签发的工作树作用域，路径、cwd 与守卫的根随之
# 切到工作树。审批、事件、产物落盘仍按真实 thread，所以不能直接改 `current_thread_id`。
current_fs_scope: ContextVar[str | None] = ContextVar(
    "sidecar_current_fs_scope",
    default=None,
)

# 宿主签发的插件绑定序列：首个元素是用户当前聚焦的 primary 实例，其余为同时
# 打开的其它工作区。工具默认操作 primary，可用 instance_id 寻址其余绑定。
current_plugin_bindings: ContextVar[tuple[PluginBinding, ...] | None] = ContextVar(
    "sidecar_current_plugin_bindings",
    default=None,
)

current_project_instructions: ContextVar[dict[str, object] | None] = ContextVar(
    "sidecar_current_project_instructions",
    default=None,
)

# 本轮会话消息（tool node 执行工具期间设置）：外部审批决定出卡 / 无确认执行前打 Agent 上下文包用
# （0.4.7 P11，``app.tools.issue_ext_context``）。只读，工具不要改里面的对象。
current_messages: ContextVar[Sequence[object] | None] = ContextVar(
    "sidecar_current_messages",
    default=None,
)


def resolve_plugin_binding(instance_id: str | None) -> PluginBinding | None:
    """按 instance_id 在已签发绑定中寻址；缺省返回 primary。

    只允许命中宿主签发的绑定——找不到时返回 None，调用方必须报错而不是
    回退构造身份。
    """
    bindings = current_plugin_bindings.get()
    if not bindings:
        return None
    if instance_id is None:
        return bindings[0]
    for binding in bindings:
        if binding["instance_id"] == instance_id:
            return binding
    return None


class AgentRequestContextTokens(NamedTuple):
    thread_id: Token[str | None]
    turn_id: Token[str | None]
    stream_id: Token[str | None]
    plugin_bindings: Token[tuple[PluginBinding, ...] | None]
    project_instructions: Token[dict[str, object] | None]


def set_agent_request_context(
    *,
    thread_id: str,
    turn_id: str | None,
    stream_id: str | None,
    plugin_bindings: list[PluginBinding] | tuple[PluginBinding, ...] | None = None,
    project_instructions: dict[str, object] | None = None,
) -> AgentRequestContextTokens:
    """Set request context and return tokens that the route must reset."""
    return AgentRequestContextTokens(
        current_thread_id.set(thread_id),
        current_turn_id.set(turn_id),
        current_stream_id.set(stream_id),
        current_plugin_bindings.set(tuple(dict(b) for b in plugin_bindings) if plugin_bindings else None),
        current_project_instructions.set(dict(project_instructions) if project_instructions else None),
    )


def browser_scope() -> str:
    """agent 浏览器该用哪个隔离键：子代理用自己的，其余回落父会话。"""
    return current_browser_scope.get() or current_thread_id.get() or "default"


@contextmanager
def browser_scope_override(scope: str) -> Iterator[None]:
    """在块内把浏览器隔离键换成 `scope`（子代理执行期间用）。

    必须成对复位，否则子代理跑完后父会话的浏览器调用会继续落到子代理的会话上。
    """
    token = current_browser_scope.set(scope)
    try:
        yield
    finally:
        current_browser_scope.reset(token)


def fs_scope_thread_id() -> str | None:
    """文件 / 终端网关调用该带的 thread_id：工作树作用域优先，其余回落当前对话。"""
    return current_fs_scope.get() or current_thread_id.get()


@contextmanager
def fs_scope_override(scope: str) -> Iterator[None]:
    """在块内把文件与终端工具的作用域换成 `scope`（隔离工作树里的子代理）。"""
    token = current_fs_scope.set(scope)
    try:
        yield
    finally:
        current_fs_scope.reset(token)


def reset_agent_request_context(tokens: AgentRequestContextTokens) -> None:
    """Restore the request task's previous context."""
    current_project_instructions.reset(tokens.project_instructions)
    current_plugin_bindings.reset(tokens.plugin_bindings)
    current_stream_id.reset(tokens.stream_id)
    current_turn_id.reset(tokens.turn_id)
    current_thread_id.reset(tokens.thread_id)
