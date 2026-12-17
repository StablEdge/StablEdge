"""上下文 Fork：子代理「带记忆」运行（设计见 docs/mode/上下文Fork设计.md §五）。

子代理只有两种能力：只读（researcher）与操作（operator）。带不带记忆是另一个正交选项
（``subagent_tool(inherit_context=true)``），执行管线完全共用（后台 / 唤醒、子任务卡片、
并行与串行规则、operator 实例锁）。带记忆时只有三处不同，都为了复用主对话的 prompt cache：

- 初始上下文：父对话的完整历史 + 父回复 + 占位工具结果 + 分叉指令；
- 能力限制：工具 schema 与父对话逐字节相同，对应能力的工具面口径在执行层拦截；
- 模型与缓存：固定父对话的模型，首个 epoch 以 ``cache_affinity`` 指向父对话的缓存键。

子执行线就是父对话的一条延续：state 里装的是完整历史，压缩判定、触发点与压缩后的行为都与父对话
相同（system 与工具始终沿用父请求）。冻结请求只在进程内存里，不落盘、不进 SSE。
"""

from __future__ import annotations

import asyncio
import json
import threading
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from app.agent.nodes.system_message import FOOT_FORK, legacy_system_text
from app.agent.prompts.definition import compose_message, protocol_declared
from app.agent.services.mode_policy import READONLY_TOOLS
from app.agent.services.tool_protocol import (
    BROWSER_TOOL,
    READONLY_ACTIONS,
    TERMINAL_TOOL,
    TEXT_FILE_TOOL,
    canonical_tool_identity,
)
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from app.tools.deferred_tool_constants import DEFERRED_META_TOOL_NAMES
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE, SUBAGENT_CAPABILITY_READONLY
from app.tools.todo_tool import TODO_TOOL_NAME

CONTEXT_FORK_METADATA_KEY = "context_fork_id"
FORK_PLACEHOLDER_RESULT = "Handed over to a forked subtask"
CONTEXT_FORK_DENIED = "context_fork_denied"
CONTEXT_FORK_UNAVAILABLE = "context_fork_unavailable"
FORK_FIRST_CHUNK_TIMEOUT_S = 10.0
_MAX_REMEMBERED_THREADS = 64
#: operator 工具面里终端只开放 execute（见 deps._get_operator_tools）。
_OPERATOR_TERMINAL_ACTIONS = frozenset({"execute"})

_FORK_ROLE = {
    SUBAGENT_CAPABILITY_READONLY: (
        "read-only subtask",
        "only read-only tools (reading files, search, web page reading, browser) and todo_write; no writing files, running commands, "
        "spawning subagents, asking the user, writing long-term memory, installing skills, or operating plugins",
        "the conclusion (key points + verifiable paths/URLs)",
    ),
    SUBAGENT_CAPABILITY_OPERABLE: (
        "operator subtask",
        "read and write workspace files (text_file), run commands (terminal's execute), and use todo_write; no browser, "
        "spawning subagents, asking the user, writing long-term memory, installing skills, or operating plugins; "
        "writing files and running commands still follow the main chat's current confirmation settings",
        "what you changed (file paths), which checks you ran and their results, and what is unfinished",
    ),
}

FORK_DIRECTIVE = """\
<context_fork>
You are a **{role}** forked from the conversation above. Use the history above only as background; do not continue its unfinished work.
Complete only the one task below, then report in a single plain reply: {report}. That reply goes back to the main chat as is.

Limits (enforced at run time; violations are rejected): {limits}. When information is missing, state your assumptions in the report; do not wait.
Here todo_write is your own checklist; it shows only on the subtask card and does not change the progress of the conversation above.
</context_fork>

Task:
{task}"""


@dataclass(frozen=True)
class FrozenParentRequest:
    """父对话一次模型调用的完整输入与输出；子执行线在它之后追加自己的消息。

    ``history`` 是父对话 state 里的消息（插入子代理目录之前），``wire_history`` 是实际发出的那份。
    """

    thread_id: str
    model_id: str
    llm_with_tools: Any
    enriched_tools: list[Any]
    system_content: str
    history: list[BaseMessage]
    wire_history: list[BaseMessage]
    catalog_message: SystemMessage | None
    snapshot_inputs: dict[str, Any]
    response: AIMessage
    conversation_id: str
    cache_epoch: int
    compact_trigger_ratio: float
    forced_tool_choice: bool = False

    def owns_tool_call(self, tool_call_id: str) -> bool:
        return any(call.get("id") == tool_call_id for call in self.response.tool_calls or [])

    def prefix_intact(self, messages: list[BaseMessage]) -> bool:
        """子执行线的历史开头仍是未压缩的父历史：此时可原样沿用父请求发出的那份前缀。"""
        if len(messages) < len(self.history):
            return False
        return all(_same_message(a, b) for a, b in zip(self.history, messages, strict=False))


_lock = threading.Lock()
_latest: OrderedDict[str, FrozenParentRequest] = OrderedDict()
_active: dict[str, FrozenParentRequest] = {}


def remember_parent_request(frozen: FrozenParentRequest) -> None:
    """记录主对话最近一次模型调用；只有带工具调用的回复才可能派出 fork。"""
    if not frozen.thread_id or not frozen.response.tool_calls:
        return
    with _lock:
        _latest[frozen.thread_id] = frozen
        _latest.move_to_end(frozen.thread_id)
        while len(_latest) > _MAX_REMEMBERED_THREADS:
            _latest.popitem(last=False)


def parent_request_for(thread_id: str, tool_call_id: str) -> FrozenParentRequest | None:
    with _lock:
        frozen = _latest.get(thread_id)
    if frozen is None or not tool_call_id or not frozen.owns_tool_call(tool_call_id):
        return None
    return frozen


def activate(fork_id: str, frozen: FrozenParentRequest) -> None:
    with _lock:
        _active[fork_id] = frozen


def deactivate(fork_id: str) -> None:
    with _lock:
        _active.pop(fork_id, None)


def active_fork(config: Mapping[str, Any] | None) -> FrozenParentRequest | None:
    metadata = (config or {}).get("metadata") or {}
    fork_id = str(metadata.get(CONTEXT_FORK_METADATA_KEY) or "")
    if not fork_id:
        return None
    with _lock:
        frozen = _active.get(fork_id)
    if frozen is None:
        raise RuntimeError(f"{CONTEXT_FORK_UNAVAILABLE}: fork {fork_id} 的父请求已失效")
    return frozen


def fork_initial_messages(frozen: FrozenParentRequest, task: str, capability: str) -> list[BaseMessage]:
    """父历史 + 父回复 + 每个未完成工具调用的固定占位结果 + 分叉指令。

    占位文本固定：同一批派出的多个 fork 到分叉指令为止逐字节相同，共享同一段前缀。
    父 system 写了分段说明时，指令是一条没有 body 的系统消息，写在 foot 的 ``fork``。
    """
    placeholders = [
        ToolMessage(content=FORK_PLACEHOLDER_RESULT, tool_call_id=str(call.get("id") or ""), name=call.get("name"))
        for call in frozen.response.tool_calls or []
    ]
    role, limits, report = _FORK_ROLE[_capability(capability)]
    directive = FORK_DIRECTIVE.format(role=role, limits=limits, report=report, task=task.strip())
    content = (
        compose_message(foot={FOOT_FORK: directive})
        if protocol_declared(frozen.system_content)
        else legacy_system_text(FOOT_FORK, directive)
    )
    return [*frozen.history, frozen.response, *placeholders, HumanMessage(content=content)]


def fork_unavailable_error(frozen: FrozenParentRequest | None) -> str | None:
    fallback = "请不带记忆运行（inherit_context=false，task 写清背景）"
    if frozen is None:
        return _error(CONTEXT_FORK_UNAVAILABLE, f"没有找到本轮的父请求，无法带记忆运行；{fallback}")
    if frozen.forced_tool_choice:
        return _error(CONTEXT_FORK_UNAVAILABLE, f"本轮强制了工具选择，带记忆的子代理无法沿用；{fallback}")
    return None


def _same_message(parent: BaseMessage, child: BaseMessage) -> bool:
    return parent is child or (parent.id is not None and parent.id == child.id)


def is_fork_allowed_call(capability: str, tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    """与同能力子代理的工具面同一口径。

    只读 = researcher：只读工具（含只读 action）+ 浏览器；
    操作 = operator：只读工具（含只读 action）+ text_file 全部 action + terminal.execute，无浏览器。
    """
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    # 分叉沿用主对话的工具列表，延迟工具要先查定义；call_deferred_tool 到这里已解包成真实工具。
    if canonical_name == TODO_TOOL_NAME or canonical_name in DEFERRED_META_TOOL_NAMES:
        return True
    if _capability(capability) == SUBAGENT_CAPABILITY_OPERABLE:
        if canonical_name == TEXT_FILE_TOOL:
            return True
        if canonical_name == TERMINAL_TOOL:
            return action in _OPERATOR_TERMINAL_ACTIONS
    elif canonical_name == BROWSER_TOOL:
        return True
    if tool_name not in READONLY_TOOLS and canonical_name not in READONLY_TOOLS:
        return False
    return canonical_name not in READONLY_ACTIONS or action in READONLY_ACTIONS[canonical_name]


def gate_context_fork_calls(
    calls: list[dict[str, Any]],
    capability: str,
) -> tuple[list[dict[str, Any]], list[tuple[ToolMessage, dict[str, Any]]]]:
    """与 ``tool_execution.gate_tool_calls`` 同形：放行能力范围内的调用，其余直接回拒绝结果、不执行。"""
    allowed: list[dict[str, Any]] = []
    denied: list[tuple[ToolMessage, dict[str, Any]]] = []
    role = _FORK_ROLE[_capability(capability)][0]
    for call in calls:
        name = str(call.get("name") or "")
        args = call.get("args") if isinstance(call.get("args"), Mapping) else {}
        if is_fork_allowed_call(capability, name, args):
            allowed.append(call)
            continue
        call_id = str(call.get("id") or "")
        content = _error(
            CONTEXT_FORK_DENIED,
            f"A {role} cannot call {name}; if needed, say so in the report for the main chat to handle",
        )
        result = {
            "tool_call_id": call_id,
            "tool_name": name,
            "tool_input": args,
            "output": content,
            "success": False,
            "duration_ms": 0,
        }
        denied.append((ToolMessage(content=content, tool_call_id=call_id, name=name), result))
    return allowed, denied


def _capability(capability: str) -> str:
    return SUBAGENT_CAPABILITY_OPERABLE if capability == SUBAGENT_CAPABILITY_OPERABLE else SUBAGENT_CAPABILITY_READONLY


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


@dataclass
class _Batch:
    leader: str
    first_chunk: asyncio.Event = field(default_factory=asyncio.Event)


_batches: dict[str, _Batch] = {}


class ForkLaunchOrder:
    """同一条父回复派出的一批 fork：第一个立即发出，其余等它收到首个响应分片（或超时）再发，

    让上游先写入缓存再被读取。批次以父回复的消息 id 区分。
    """

    def __init__(self, frozen: FrozenParentRequest, fork_id: str) -> None:
        self._key = f"{frozen.thread_id}:{frozen.response.id or id(frozen.response)}"
        self._fork_id = fork_id
        batch = _batches.get(self._key)
        if batch is None:
            batch = _batches[self._key] = _Batch(leader=fork_id)
        self._batch = batch

    @property
    def is_leader(self) -> bool:
        return self._batch.leader == self._fork_id

    async def wait_turn(self, timeout_s: float = FORK_FIRST_CHUNK_TIMEOUT_S) -> None:
        if self.is_leader:
            return
        try:
            await asyncio.wait_for(self._batch.first_chunk.wait(), timeout=timeout_s)
        except TimeoutError:
            pass

    def first_chunk_arrived(self) -> None:
        if self.is_leader:
            self._batch.first_chunk.set()

    def close(self) -> None:
        if self.is_leader:
            self._batch.first_chunk.set()
            _batches.pop(self._key, None)
