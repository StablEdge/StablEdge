"""规则刷新时按调用判定影响范围（#22）。

以前目标作用域的规则一刷新，整批调用都打回重调。现在只拦「受新规则管辖目录里的写操作和命令」：
- 受管辖：调用的某个目标解析出的规则集正是这次要下发、而本 AI 还没读过的新规则集；
- 拦哪些：由 ``blocks_on_rule_refresh`` 一处决定——只放行只读的调用（判定复用 ``mode_policy.READONLY_TOOLS``
  与 ``tool_protocol.is_readonly_tool_call``），其余一律拦；终端 execute / write 不管命令内容都算写
  （命令能做什么静态看不出来）；
- 新规则全文挂在哪里：有调用被拦时挂在按调用顺序第一条被拦下的结果上（见
  ``project_instruction_rejections``），同批的读不再重复挂；只有读受影响时挂在第一条受影响读操作的结果末尾。

只有带路径目标的调用会进 ``split_affected_calls``；没有路径目标的调用（subagent、memory、MCP、browser 等）
不受规则刷新影响、照常执行，所以把 ``blocks_on_rule_refresh`` 改成恒返回 True 并不能退回旧的「整批作废」；
要退回还得让预检在刷新时拒掉整批调用。
「已读新规则」的判定仍按各 AI 自己的历史（``project_instruction_delivery``），这里不改。
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from typing import Any

from app.agent.services.mode_policy import READONLY_TOOLS
from app.agent.services.project_instruction_coverage import rulesets_covered_by_active
from app.agent.services.project_instruction_delivery import refreshed_rules_block
from app.agent.services.tool_protocol import MERGED_TOOL_NAMES, is_readonly_tool_call
from app.primitives.messages import BaseMessage, ToolMessage
from app.runtime.context import current_project_instructions


def blocks_on_rule_refresh(call: Mapping[str, Any]) -> bool:
    """受新规则管辖时要拦下的调用：写操作与命令。只有明确只读的放行，拿不准的一律拦（fail-closed）。

    整工具只读的（``READONLY_TOOLS`` 里不分 action 的）直接放行；合并后的领域工具（text_file、office 等）
    必须按 action 判定，不能因为含只读 action 就整体放行。
    """
    name = str(call.get("name") or "")
    if name in READONLY_TOOLS and name not in MERGED_TOOL_NAMES:
        return False
    args = call.get("args") if isinstance(call.get("args"), dict) else {}
    return not is_readonly_tool_call(name, args)


def sync_request_snapshot(state_update: Mapping[str, Any]) -> None:
    """请求级规则快照（派子代理时继承）跟着切到新作用域。

    只在 state 确实切换时调（有调用被拦，或规则已挂到读结果上），否则两边会不一致。
    """
    request_snapshot = current_project_instructions.get()
    if not isinstance(request_snapshot, dict):
        return
    current_project_instructions.set(
        {
            **request_snapshot,
            "content": state_update["project_agent_instructions"],
            "fingerprint": state_update["project_agent_instructions_fingerprint"],
            "_active_snapshots": state_update["project_instruction_active_snapshots"],
            "_active_bundle_fingerprint": state_update["project_instruction_active_bundle_fingerprint"],
            "index": state_update["project_instruction_index"],
            "index_revision": state_update["project_instruction_index_revision"],
            "index_complete": state_update["project_instruction_index_complete"],
        }
    )


def split_affected_calls(
    calls: Sequence[dict[str, Any]],
    coverage: Sequence[frozenset[int]],
    snapshots: Mapping[int, Mapping[str, Any]],
    pending: Sequence[Mapping[str, Any]],
    active: Sequence[Any],
    skip: set[int],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """受新规则管辖的调用分成 (要拦的写和命令, 放行的读)，按批内顺序。

    已在生效作用域里的规则集（如工作区根）不算新规则。一个调用都对不上时回到整批拦下：
    不能让新规则生效却没有任何结果带上规则正文。
    """
    fresh = {
        str(snapshot.get("ruleset_fingerprint") or "")
        for snapshot in pending
        if not rulesets_covered_by_active([snapshot], active)
    }
    blocked: list[dict[str, Any]] = []
    readers: list[dict[str, Any]] = []
    for index, covering in enumerate(coverage):
        if index in skip:
            continue
        fingerprints = {
            str(snapshots[target].get("ruleset_fingerprint") or "") for target in covering if target in snapshots
        }
        if fingerprints & fresh:
            (blocked if blocks_on_rule_refresh(calls[index]) else readers).append(calls[index])
    if not blocked and not readers:
        blocked = [call for index, call in enumerate(calls) if index not in skip]
    return blocked, readers


def attach_rules_notice(
    messages: list[BaseMessage],
    model_contents: dict[str, str],
    call_id: str,
    rules: str,
    *,
    skip_ids: Collection[str] = (),
) -> tuple[list[BaseMessage], dict[str, str]]:
    """把新规则块追加到已执行读操作的结果末尾，并记成该条的 ``model_content``，回放逐字一致。

    执行过的工具输出已转义同名标签，这里追加的块由系统写出，下一次预检据此判定已送达。
    *skip_ids* 是要原样透传的 Skill 结果（Q279）：不挂、也不为它生成 ``model_content``，改挂同批其他文本结果；
    没有其他结果就不挂（规则留到下一次预检再送）。
    """
    text = rules.strip()
    if not call_id or not text:
        return messages, model_contents
    textual = [
        index
        for index, message in enumerate(messages)
        if isinstance(message, ToolMessage)
        and isinstance(message.content, str)
        and message.tool_call_id
        and message.tool_call_id not in skip_ids
    ]
    # 指定的读结果不是纯文本（如多模态块）时退到本批第一条文本结果，规则不能丢。
    preferred = [index for index in textual if messages[index].tool_call_id == call_id]
    chosen = (preferred or textual)[:1]
    if not chosen:
        return messages, model_contents
    index = chosen[0]
    message = messages[index]
    content = f"{message.content}\n\n{refreshed_rules_block(text)}"
    updated = list(messages)
    updated[index] = message.model_copy(update={"content": content})
    return updated, {**model_contents, str(message.tool_call_id): content}
