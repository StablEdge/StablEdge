"""Deterministic evidence gate for host-bound Plugin Workspace turns.

惰性门（写后必验）：绑定存在只是「可以操作插件」，不再意味着「这轮必须操作
插件」。本轮完全没碰 plugin_workspace 工具时直接放行——普通文件 / 命令工作不被
插件绑定劫持。一旦对某个实例发起 invoke_action，则按实例校验证据链：写动作必须
返回 applied=true，写后必须重新 get_context 读到真实 snapshot 验证可见状态。禁止
模型用文本模拟 Tool 成功。

「写前必读」只在 prompt 层要求，不再作为硬门：``tool_results`` 每轮清空，模型
续写上一轮已读过的实例（或工作区中途重建换了 instance_id）时，本轮首个工具就是
invoke_action；而“首次写之前有没有读”是一个**事后无法补救**的顺序条件——曾让
模型按提示连读三次 snapshot 仍被判未完成，43 个元素全部落地却报「未完成」。写
已经不可撤销，门能保证的是“汇报之前必须核对真实状态”，故缺少写前读时只把它
写进重试指引，要求模型立即 get_context 逐项核对。
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, Optional

from app.agent.context.background_compact_constants import UNANCHORED_MESSAGE_KEY
from app.agent.context.compact_cut import unanchored
from app.agent.context_fork import active_fork
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_PLUGIN_GUARD_FINAL
from app.agent.nodes.system_message import FOOT_PLUGIN_GUARD, system_message
from app.agent.prompts.definition import protocol_declared
from app.agent.state import AgentState
from app.primitives.config import RunnableConfig
from app.primitives.messages import AIMessage, BaseMessage

logger = logging.getLogger(__name__)

PLUGIN_WORKSPACE_TOOL_NAME = "plugin_workspace"
PLUGIN_GUARD_RETRY = "retry"
PLUGIN_GUARD_PASS = "pass"
PLUGIN_GUARD_BLOCKED = "blocked"
MAX_PLUGIN_GUARD_RETRIES = 2
_DENIAL_MARKERS = ("用户拒绝", "未确认或已取消", "系统已自动取消")


@dataclass(frozen=True)
class PluginEvidence:
    context_indices: tuple[int, ...]
    invoke_indices: tuple[int, ...]
    applied_indices: tuple[int, ...]

    @property
    def has_context_before_first_invoke(self) -> bool:
        return bool(self.invoke_indices and self.context_indices and self.context_indices[0] < self.invoke_indices[0])

    @property
    def latest_invoke_applied(self) -> bool:
        return bool(
            self.invoke_indices and self.applied_indices and self.invoke_indices[-1] == self.applied_indices[-1]
        )

    @property
    def has_post_action_context(self) -> bool:
        return bool(self.invoke_indices and self.context_indices and self.context_indices[-1] > self.invoke_indices[-1])


def collect_plugin_evidence(
    results: list[dict[str, Any]],
    default_instance_id: str,
) -> dict[str, PluginEvidence]:
    """按目标实例分组收集 plugin_workspace 证据。

    tool_input 未写 instance_id 的调用归到 primary（工具层的缺省寻址与此
    一致），保证证据归属和实际执行目标一致。
    """
    contexts: dict[str, list[int]] = {}
    invokes: dict[str, list[int]] = {}
    applied: dict[str, list[int]] = {}
    for index, result in enumerate(results):
        if result.get("tool_name") != PLUGIN_WORKSPACE_TOOL_NAME:
            continue
        tool_input = result.get("tool_input")
        if not isinstance(tool_input, dict):
            continue
        instance = str(tool_input.get("instance_id") or default_instance_id)
        action = tool_input.get("action")
        output = _parse_json_object(result.get("output"))
        if action == "get_context" and _is_context_result(output):
            contexts.setdefault(instance, []).append(index)
        elif action == "invoke_action":
            invokes.setdefault(instance, []).append(index)
            if output.get("applied") is True:
                applied.setdefault(instance, []).append(index)
    return {
        instance: PluginEvidence(
            tuple(contexts.get(instance, ())),
            tuple(invokes.get(instance, ())),
            tuple(applied.get(instance, ())),
        )
        for instance in {*contexts, *invokes, *applied}
    }


def plugin_requirement(state: AgentState) -> str | None:
    bindings = list(state.get("plugin_bindings") or [])
    if not bindings:
        return None
    default_instance = str(bindings[0].get("instance_id") or "")
    evidence_map = collect_plugin_evidence(
        list(state.get("tool_results") or []),
        default_instance,
    )
    for instance, evidence in evidence_map.items():
        # 惰性门：本轮没对该实例发起写动作就不设门槛；只读 get_context 或
        # 完全没碰插件的普通工作直接放行。
        if not evidence.invoke_indices:
            continue
        if not evidence.latest_invoke_applied:
            return f"实例 {instance} 最近一次插件写动作没有返回 applied=true。"
        if not evidence.has_post_action_context:
            if not evidence.has_context_before_first_invoke:
                # 写前没读、写后也没读：唯一能补救的动作是现在读。指引必须可执行，
                # 不能只说“写前应先读”——那一步已经过去，模型照做也过不了门。
                return (
                    f"对实例 {instance} 本轮在未读取 snapshot 的情况下直接发起了写动作。"
                    "请立即调用 plugin_workspace(get_context) 读取该实例当前的真实 snapshot，"
                    "逐项核对已写入的内容是否生效，再据实汇报（未生效的部分必须说明）。"
                )
            return f"实例 {instance} 写动作后尚未重新读取新版 snapshot 验证可见状态。"
        if not evidence.has_context_before_first_invoke:
            logger.info(
                "plugin_guard: instance %s was written before any get_context this turn; "
                "accepted because the latest write applied and a post-write snapshot was read",
                instance,
            )
    return None


def retry_guidance(requirement: str) -> str:
    return f"当前回答不能提交：{requirement}\n请立即补齐真实 Tool 调用；不得用文字模拟 accepted、applied 或 snapshot。"


def make_plugin_guard_node():
    # config 注解必须写成 Optional[RunnableConfig]:本模块启用了 PEP 563
    # (from __future__ import annotations),注解在运行时是字符串,而 LangGraph
    # 的 KWARGS_CONFIG_KEYS 白名单只收 'RunnableConfig' / 'Optional[RunnableConfig]'
    # 两种字符串形式,不认 PEP 604 的 'RunnableConfig | None'。写错会静默跳过注入
    # (只发一条 UserWarning),config 恒为 None,自定义事件派发随之失效。
    async def plugin_guard_node(
        state: AgentState,
        config: Optional[RunnableConfig] = None,  # noqa: UP045 — LangGraph 注入白名单要求
    ) -> dict[str, Any]:
        requirement = plugin_requirement(state)
        if requirement is None:
            return {"plugin_guard_status": PLUGIN_GUARD_PASS, "plugin_guard_retry_count": 0}

        retries = state.get("plugin_guard_retry_count", 0)
        denied = _latest_action_denied(list(state.get("tool_results") or []))
        maxed = (
            denied
            or retries >= MAX_PLUGIN_GUARD_RETRIES
            or (state.get("max_iterations", 0) > 0 and state.get("iteration", 0) >= state.get("max_iterations", 0))
        )
        if not maxed:
            retry, seen_update = system_message(
                state, FOOT_PLUGIN_GUARD, retry_guidance(requirement), protocol_declared=_fork_declared(config)
            )
            return {
                "plugin_guard_status": PLUGIN_GUARD_RETRY,
                "plugin_guard_retry_count": retries + 1,
                "messages": [*_rejected_answer(state), retry],
                **seen_update,
            }

        prefix = "用户未批准插件写操作。" if denied else "系统没有取得可验证的插件操作证据。"
        content = f"未完成：{prefix}{requirement}"
        await _dispatch_final(content, config)
        return {
            "plugin_guard_status": PLUGIN_GUARD_BLOCKED,
            "messages": [
                *_rejected_answer(state),
                AIMessage(content=content, additional_kwargs={UNANCHORED_MESSAGE_KEY: True}),
            ],
        }

    return plugin_guard_node


def _rejected_answer(state: AgentState) -> list[BaseMessage]:
    """被驳回的那次回答：前端已撤回或从未外发，没有对应 segment。按原 id 替换成带标记的副本，后台压缩不拿它当切点。"""
    messages = list(state.get("messages") or [])
    last = messages[-1] if messages else None
    if isinstance(last, AIMessage) and last.id and not last.tool_calls:
        return [unanchored(last)]
    return []


def _fork_declared(config: RunnableConfig | None) -> bool:
    """分叉子图沿用父 system：父 system 写了分段说明时，重试指引与分叉指令一样写进 foot。"""
    try:
        frozen = active_fork(config)
    except RuntimeError:
        # 父请求已失效时不该让校验门报错，退回纯文本。
        return False
    return frozen is not None and protocol_declared(frozen.system_content)


def route_after_plugin_guard(state: AgentState) -> str:
    status = state.get("plugin_guard_status")
    if status == PLUGIN_GUARD_RETRY:
        return "agent"
    return "end"


def _parse_json_object(value: Any) -> dict[str, Any]:
    if not isinstance(value, str):
        return {}
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _is_context_result(output: dict[str, Any]) -> bool:
    context = output.get("context")
    return isinstance(context, dict) and isinstance(context.get("version"), int)


def _latest_action_denied(results: list[dict[str, Any]]) -> bool:
    for result in reversed(results):
        tool_input = result.get("tool_input")
        if result.get("tool_name") != PLUGIN_WORKSPACE_TOOL_NAME or not isinstance(tool_input, dict):
            continue
        if tool_input.get("action") != "invoke_action":
            continue
        output = str(result.get("output") or "")
        return any(marker in output for marker in _DENIAL_MARKERS)
    return False


async def _dispatch_final(content: str, config: RunnableConfig | None) -> None:
    await dispatch(CUSTOM_EVENT_PLUGIN_GUARD_FINAL, {"content": content})
