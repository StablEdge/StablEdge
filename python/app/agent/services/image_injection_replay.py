"""重放历史时，在每组工具结果之后重建当时的附图消息。

附图消息只在运行时插入、不进对话历史；下一轮少了它（或字节不同），缓存前缀就从这里断开。

运行时把附图决定（文字索引原文 + 实际附上的路径）随 ``tool_result_reminder`` 帧发给前端，
存进产图那条工具结果段，下一轮作为 tool 历史项 ``additional_kwargs[IMAGE_INJECTION_META_KEY]``
交回；message_builder 把 history 一并传进来，这里按 tool_call_id 取回（同 id 按出现顺序）。
这里按它重建：图片只取 ``image_payload_store`` 里当时那份缓存，不重读文件、不重新压缩，图片
文件删了或改了也一致。决定里路径和文字都为空表示当时没附图（非多模态），回放也不附；
路径为空但有文字是「一张都没附上」的说明，回放照发这条文字。

没有决定的旧数据仍按工具输出文本重算（重新读图）；缓存取不到时打 ``IMAGE_REPLAY_CACHE_MISS``
并退回重算，前缀可能从这里断开一次，但对话照常进行。

跨轮总额：message_builder 传入 ``deferred`` 时，每组先只留占位，由 ``image_budget.allocate_request_images``
按位置由新到旧和用户图片共用一个 ``RequestImageBudget``。回放原有的单批预算 / 张数上限是第二道约束：
有决定时路径本就是当时过了这些上限的，重算时由 ``inject_images`` 先挡，被它挡下的不占总额。
放不下的图片原位留中性占位；有决定时先用元数据里的大小判断，放不下的不读缓存；旧数据重算
必须先读图才知道大小，只在额度已耗尽时跳过重算。

路径守卫（Q161⑧）先于预算：决定里的路径落在宿主下发的合法根之外时，原位留占位，不查缓存映射、
不读盘、不占总额，也不退回重算。底层 ``image_payload_persistence._first_cached_row`` 同样拦一道。
"""

from __future__ import annotations

import logging
import os
from collections import defaultdict, deque
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from app.agent.model_slots import SLOT_AGENT
from app.agent.services.image_injection import (
    ToolImageInjection,
    extract_injectable_image_paths,
    guess_image_mime,
    tool_image_injection,
)
from app.agent.services.image_injection_constants import (
    IMAGE_INJECTION_META_KEY,
    IMAGE_REPLAY_CACHE_MISS,
    META_PATHS_KEY,
    META_TEXT_KEY,
)
from app.agent.services.tool_protocol import unwrap_deferred_call
from app.api.agent.contracts import HistoryItem, ImageAttachment
from app.api.agent.image_budget import (
    DeferredImageMessages,
    RequestImageBudget,
    budget_image_blocks,
    replay_image_not_sent_block,
)
from app.api.agent.image_media_constants import IMAGE_REPLAY_OUTSIDE_SCOPE_REASON
from app.api.agent.image_path_guard import image_path_in_scope
from app.api.agent.image_payload_blocks import image_block_from_data_url
from app.api.agent.image_payload_persistence import first_cached_data_url, first_cached_payload_size
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.runtime.context import current_thread_id
from app.tools.view_image_constants import (
    AUTO_IMAGE_INJECTION_KEY,
    MAX_IMAGES_PER_INJECTION,
    VIEW_IMAGE_ACCEPTED_PREFIX,
    VIEW_IMAGE_TOOL_NAME,
)

logger = logging.getLogger(__name__)


def injection_meta(kwargs: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """tool 历史项 / ToolMessage ``additional_kwargs`` 里的附图决定；形状不对视同没有（走旧数据重算）。"""
    meta = (kwargs or {}).get(IMAGE_INJECTION_META_KEY)
    if not isinstance(meta, Mapping):
        return None
    text, paths = meta.get(META_TEXT_KEY), meta.get(META_PATHS_KEY)
    if not isinstance(text, str) or not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        return None
    return {META_TEXT_KEY: text, META_PATHS_KEY: list(paths)}


def _injection_message(content: list[dict[str, Any]]) -> HumanMessage:
    return HumanMessage(content=content, additional_kwargs={AUTO_IMAGE_INJECTION_KEY: True})


def _admits(budget: RequestImageBudget, att: ImageAttachment, *, thread_id: str) -> bool:
    """读缓存之前先判断：路径在根外，额度已耗尽，或元数据里的 base64 大小（data URL 的下界）已经放不下。

    根外必须显式拒绝：底层对根外路径返回 None，这里若当成「大小未知」放行，会变成缓存缺失 → 重算。
    """
    if not image_path_in_scope(att.path):
        return False
    if not budget.admits():
        return False
    known = first_cached_payload_size(att, thread_id=thread_id)
    return known is None or budget.fits(known)


def _message_from_meta(
    meta: Mapping[str, Any], *, thread_id: str, budget: RequestImageBudget | None = None
) -> HumanMessage | None:
    """按落库的决定从缓存重建；任何一张取不到返回 None（调用方退回重算）。

    带 ``budget`` 时按附图顺序逐张扣总额，放不下的原位留占位、不读缓存。
    """
    blocks: list[dict[str, Any]] = []
    for path in meta[META_PATHS_KEY]:
        att = ImageAttachment(path=path, name=os.path.basename(path), mime_type=guess_image_mime(path))
        if not image_path_in_scope(path):  # 守卫先于预算：不读盘、不占额度、不重算
            blocks.append(replay_image_not_sent_block(path, IMAGE_REPLAY_OUTSIDE_SCOPE_REASON))
            continue
        if budget is not None and not _admits(budget, att, thread_id=thread_id):
            blocks.append(replay_image_not_sent_block(path))
            continue
        data_url = first_cached_data_url(att, thread_id=thread_id)
        block = image_block_from_data_url(data_url) if data_url else None
        if block is None:
            logger.warning("%s: replayed image payload not cached; recomputing from the file", IMAGE_REPLAY_CACHE_MISS)
            return None
        if budget is not None and not budget.take(len(data_url or "")):
            block = replay_image_not_sent_block(path)
        blocks.append(block)
    return _injection_message([{"type": "text", "text": meta[META_TEXT_KEY]}, *blocks])


def _replayed_success(tool_name: str, output: str) -> bool:
    """历史里只有工具输出文本：截图类靠输出里的路径行判断，view_image 看是否接受了图片。"""
    if output.startswith("Error"):
        return False
    if tool_name == VIEW_IMAGE_TOOL_NAME:
        return output.startswith(VIEW_IMAGE_ACCEPTED_PREFIX)
    return True


def _replayed_results(calls: Mapping[str, Mapping[str, Any]], group: list[ToolMessage]) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    for tool_message in group:
        call = calls.get(tool_message.tool_call_id)
        if call is None:
            continue
        output = tool_message.content if isinstance(tool_message.content, str) else str(tool_message.content)
        results.append(
            {
                "tool_call_id": tool_message.tool_call_id,
                "tool_name": call.get("name", ""),
                "tool_input": call.get("args") or {},
                "output": output,
                "success": _replayed_success(str(call.get("name") or ""), output),
            }
        )
    return results


def _recompute(
    results: list[dict[str, Any]],
    *,
    thread_id: str,
    model_key: str,
) -> ToolImageInjection | None:
    """旧数据：按工具输出文本重算当时的附图（会重新读图）。"""
    state = {"model_supports_vision": True, "model_config": {SLOT_AGENT: model_key}}
    token = current_thread_id.set(thread_id) if thread_id else None
    try:
        return tool_image_injection(state, results)
    finally:
        if token is not None:
            current_thread_id.reset(token)


def _exhausted_placeholders(results: list[dict[str, Any]]) -> HumanMessage | None:
    """额度已耗尽的旧数据：不重算、不读图，候选路径（同样受张数上限）逐个留占位。"""
    paths = list(dict.fromkeys(path for result in results for path in extract_injectable_image_paths(result)))
    if not paths:
        return None
    return _injection_message([replay_image_not_sent_block(path) for path in paths[:MAX_IMAGES_PER_INJECTION]])


def _history_metas(history: Sequence[HistoryItem] | None) -> dict[str, deque[dict[str, Any] | None]]:
    metas: dict[str, deque[dict[str, Any] | None]] = defaultdict(deque)
    for item in history or []:
        if (item.type or item.role) == "tool" and item.tool_call_id:
            metas[item.tool_call_id].append(injection_meta(item.additional_kwargs))
    return metas


def _group_meta(group: list[ToolMessage], metas: dict[str, deque[dict[str, Any] | None]]) -> dict[str, Any] | None:
    found: dict[str, Any] | None = None
    for tool_message in group:
        queued = metas.get(tool_message.tool_call_id)
        meta = queued.popleft() if queued else None
        meta = meta or injection_meta(tool_message.additional_kwargs)
        found = found or meta
    return found


def _group_injection(
    calls: Mapping[str, Mapping[str, Any]],
    group: list[ToolMessage],
    meta: Mapping[str, Any] | None,
    *,
    thread_id: str,
    model_key: str,
    budget: RequestImageBudget | None = None,
) -> HumanMessage | None:
    if meta is not None:
        if not meta[META_PATHS_KEY] and not meta[META_TEXT_KEY]:
            return None
        checkpoint = budget.checkpoint() if budget is not None else None
        rebuilt = _message_from_meta(meta, thread_id=thread_id, budget=budget)
        if rebuilt is not None:
            return rebuilt
        if budget is not None and checkpoint is not None:
            budget.rollback(checkpoint)  # 缓存缺失退回重算：这一组已扣的额度退回去
    results = _replayed_results(calls, group)
    if budget is not None and not budget.admits():
        return _exhausted_placeholders(results)
    outcome = _recompute(results, thread_id=thread_id, model_key=model_key)
    if outcome is None or outcome.message is None or budget is None:
        return outcome.message if outcome is not None else None
    # 重算必须先读图才知道大小（与原回放一致）；被 inject_images 自己上限挡下的不在这里，不占总额。
    content = list(outcome.message.content)
    return _injection_message(budget_image_blocks(content, outcome.paths, budget))  # type: ignore[arg-type]


def _deferred_group(
    calls: Mapping[str, Mapping[str, Any]],
    group: list[ToolMessage],
    meta: Mapping[str, Any] | None,
    *,
    thread_id: str,
    model_key: str,
) -> Callable[[RequestImageBudget | None], HumanMessage | None]:
    """延后到分配总额时才重建；任何异常都只丢这一组附图，不中断整轮。"""

    def factory(budget: RequestImageBudget | None) -> HumanMessage | None:
        try:
            return _group_injection(calls, group, meta, thread_id=thread_id, model_key=model_key, budget=budget)
        except Exception:
            logger.warning("Replayed tool image injection failed; keeping text tool results only", exc_info=True)
            return None

    return factory


def replay_tool_image_injections(
    messages: list[BaseMessage],
    *,
    supports_vision: bool,
    thread_id: str = "",
    model_key: str = "",
    history: Sequence[HistoryItem] | None = None,
    deferred: DeferredImageMessages | None = None,
) -> list[BaseMessage]:
    """在每组工具结果之后插回当时的附图消息；非多模态模型原样返回（与运行时同一闸门）。

    带 ``deferred`` 时只插占位，由 ``image_budget.allocate_request_images`` 在分配跨轮总额时重建；
    不带时立即重建，只受回放原有的上限约束。
    """
    if not supports_vision:
        return messages
    metas = _history_metas(history)
    out: list[BaseMessage] = []
    index = 0
    while index < len(messages):
        message = messages[index]
        out.append(message)
        index += 1
        if not isinstance(message, AIMessage) or not message.tool_calls:
            continue
        calls = {str(call.get("id") or ""): unwrap_deferred_call(call) for call in message.tool_calls}
        group: list[ToolMessage] = []
        while index < len(messages) and isinstance(messages[index], ToolMessage):
            group.append(messages[index])  # type: ignore[arg-type]
            index += 1
        out.extend(group)
        factory = _deferred_group(calls, group, _group_meta(group, metas), thread_id=thread_id, model_key=model_key)
        injected = deferred.defer(factory) if deferred is not None else factory(None)
        if injected is not None:
            out.append(injected)
    return out


__all__ = ["injection_meta", "replay_tool_image_injections"]
