"""DAB 拒收 Skill 工具结果（Q279）后的历史改写与结束这一轮用的错误。

流程在 ``agent_node_invoke`` 里：识别到拒收且拿到 tool_use_id 时，把这些结果换成占位文本、
推进 cache epoch 后重发一次；还失败、或拿不到 id，就抛本模块构造的结构化错误结束这一轮。
这里只放不依赖请求上下文的纯逻辑，便于单测。
"""

from __future__ import annotations

import dataclasses
from collections.abc import Collection, Sequence
from typing import Any

from app.agent.context.cache_boundary import BoundaryReason, CacheDecision, CacheSnapshot, rebase_cache_decision
from app.agent.context.cache_metadata import fingerprint
from app.agent.nodes.prepared_request import PreparedRequest
from app.agent.skill_identity import verbatim_result_indices
from app.agent.skill_result_constants import SKILL_RESULT_WITHHELD_PLACEHOLDER
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.serialization import messages_to_dicts
from app.primitives.messages import BaseMessage, RemoveMessage, ToolMessage


def _first_backend_error(exc: BaseException) -> BackendProxyHttpError | None:
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return current
        current = current.__cause__ or current.__context__
    return None


def rejected_skill_result_ids(exc: BaseException) -> tuple[str, ...] | None:
    """异常链里第一处 DAB 结构化错误是不是 Skill 结果校验拒绝；是则返回 tool_use_id（可能为空）。"""
    error = _first_backend_error(exc)
    return error.info.skill_validation_ids if error is not None else None


def withhold_skill_results(
    messages: Sequence[BaseMessage], ids: Collection[str]
) -> tuple[list[BaseMessage], list[str]]:
    """把 *ids* 对应的 tool_result 换成占位文本（保留消息 id，便于 ``add_messages`` 原位替换）。

    只替换要原样透传的 Skill 结果（按配对的 tool_call 与当前正文判断，见 ``skill_identity``）：DAB 给的 id
    落在别的结果上说明定位不对，不替换，调用方按无法定位处理。
    已经是占位文本的不算「换过」：同一个 id 第二次被拒说明问题不在正文，不能再重发。
    :returns: ``(新消息列表, 实际被替换的 tool_call_id)``。
    """
    targets = set(ids)
    verbatim = verbatim_result_indices(messages)
    replaced: list[str] = []
    out: list[BaseMessage] = []
    for index, message in enumerate(messages):
        if (
            isinstance(message, ToolMessage)
            and index in verbatim
            and message.tool_call_id in targets
            and message.content != SKILL_RESULT_WITHHELD_PLACEHOLDER
        ):
            message = message.model_copy(update={"content": SKILL_RESULT_WITHHELD_PLACEHOLDER})
            replaced.append(message.tool_call_id)
        out.append(message)
    return out, replaced


def withhold_prepared(prepared: PreparedRequest, ids: Collection[str]) -> tuple[PreparedRequest, list[str]]:
    """在已组好的请求（wire 历史 + 发给模型的消息）里替换结果，并按新历史重算前缀指纹。"""
    wire_history, replaced = withhold_skill_results(prepared.wire_history, ids)
    llm_messages, replaced_llm = withhold_skill_results(prepared.llm_messages, ids)
    replaced = list(dict.fromkeys([*replaced, *replaced_llm]))
    if not replaced:
        return prepared, []
    snapshot: CacheSnapshot = dataclasses.replace(
        prepared.snapshot,
        history_prefix_fingerprint=fingerprint(messages_to_dicts(wire_history)),
    )
    return prepared._replace(wire_history=wire_history, llm_messages=llm_messages, snapshot=snapshot), replaced


def withhold_in_request(
    prepared: PreparedRequest, decision: CacheDecision, ids: Collection[str]
) -> tuple[PreparedRequest, CacheDecision, list[str]]:
    """替换结果并把 cache 决策推进一格。

    改写的是已登记过的历史前缀，同 epoch 重发会撞 DAB 的前缀漂移 409，所以必须换 epoch。
    :returns: ``(新 prepared, 新决策, 实际被替换的 tool_call_id)``；没替换到时原样返回。
    """
    updated, replaced = withhold_prepared(prepared, ids)
    if not replaced:
        return prepared, decision, []
    snapshot = updated.snapshot
    rebased = rebase_cache_decision(decision)
    reasons = tuple(dict.fromkeys([*rebased.boundary_reasons, BoundaryReason.HISTORY_REWRITTEN.value]))
    meta = snapshot.context_meta(
        compacted=bool(decision.context_meta.get("compacted")),
        role=str(decision.context_meta.get("request_role") or ""),
    )
    meta["cache_boundary_reasons"] = list(reasons)
    new_decision = dataclasses.replace(rebased, boundary_reasons=reasons, cache_snapshot=snapshot, context_meta=meta)
    return updated, new_decision, replaced


def skill_result_turn_error(exc: BaseException, *, code: str, detail: str) -> BaseException:
    """结束这一轮用的错误：沿用原错误的状态与关联 ID，换成本地错误码与说明，不再可重试。"""
    error = _first_backend_error(exc)
    if error is None:
        return exc
    info = dataclasses.replace(error.info, code=code, detail=detail, retryable=False, skill_validation_ids=None)
    ended = BackendProxyHttpError(info)
    ended.__cause__ = exc
    return ended


def apply_withheld_to_update(update: dict[str, Any], history: Sequence[BaseMessage], ids: Collection[str]) -> None:
    """本轮换过结果时，把占位文本写回 graph state 的持久历史（就地改 *update*）。

    压缩过的更新以 ``RemoveMessage`` 开头、整段重写历史，直接在其中替换；否则把换过的
    ToolMessage（沿用原消息 id）排在本轮回复前，由 ``add_messages`` 按 id 原位替换。
    """
    if not ids:
        return
    messages = list(update.get("messages") or [])
    if messages and isinstance(messages[0], RemoveMessage):
        update["messages"], _ = withhold_skill_results(messages, ids)
        return
    replaced, _ = withhold_skill_results(history, ids)
    withheld = [after for before, after in zip(history, replaced, strict=True) if after is not before and after.id]
    update["messages"] = [*withheld, *messages]
