"""DAB「企业 Skill 不可用、本轮跳过」信号到 LangChain chunk 的薄适配。

两种来源：
- 新版 DAB：流式 `skill_skipped` 事件（每条被跳过的 tool_result 一条，可能先于首个
  thinking / delta / done，也可能紧贴 done / error），非流式 `/llm/chat` 响应体的
  `skills_skipped` 数组（元素字段同事件，无 `type`；仅在有跳过时出现）。
- 旧版 DAB：整轮 409 / 流内 error，`code` 与 `category` 同时命中才算「Skill 已下线」。
  旧版错误不带任何 Skill / 工具标识，sidecar 只负责把 code、category 透传给前端，
  由前端触发一次目录同步并提示用户重试；这里不重发、不改写历史。

只按白名单透传字段：标识类走 `safe_id`，修订号只认正整数，否则置 `None`。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any, Final

from app.primitives.messages import AIMessageChunk, BaseMessage
from app.primitives.outputs import ChatGenerationChunk

from .upstream_error import CATEGORY_DAB_ENCRYPTION_SKILL, safe_id

#: DAB 流式事件类型（与 sidecar 外发的 `SSE.SKILL_SKIPPED` 同名）。
SKILL_SKIPPED_EVENT: Final = "skill_skipped"
#: DAB 非流式 `/llm/chat` 响应体字段。
SKILLS_SKIPPED_FIELD: Final = "skills_skipped"
#: 旁路 chunk 的 `additional_kwargs` 键；`stream_chunks._normalize_chunk` 据此逐条外发。
SKILL_SKIPPED_KEY: Final = "skill_skipped"
#: 签名思考块在 ``additional_kwargs`` 里的键（流式 done 分支同名，下一轮原样回传）。
THINKING_BLOCKS_KEY: Final = "thinking_blocks"

FIELD_SKILL_UUID: Final = "skill_uuid"
FIELD_VERSION_UUID: Final = "version_uuid"
FIELD_TOOL_USE_ID: Final = "tool_use_id"
FIELD_CODE: Final = "code"
FIELD_REASON: Final = "reason"
FIELD_AVAILABILITY_REVISION: Final = "availability_revision"

CODE_SKILL_VERSION_NOT_EXECUTABLE: Final = "SKILL_VERSION_NOT_EXECUTABLE"
REASON_VERSION_NOT_EXECUTABLE: Final = "version_not_executable"
#: 旧版 DAB 整轮失败时的粗分类；与 code 同时命中才认定为「Skill 已下线」。
CATEGORY_ENCRYPTION_SKILL: Final = CATEGORY_DAB_ENCRYPTION_SKILL

_ID_FIELDS: Final = (FIELD_SKILL_UUID, FIELD_VERSION_UUID, FIELD_TOOL_USE_ID, FIELD_CODE, FIELD_REASON)


def _positive_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if value > 0 else None


def sanitize_skipped(item: Any) -> dict[str, Any] | None:
    """白名单投影一条跳过记录；缺 `skill_uuid` 的记录无法定位，丢弃。"""
    if not isinstance(item, dict):
        return None
    out: dict[str, Any] = {field: safe_id(item.get(field)) for field in _ID_FIELDS}
    if not out[FIELD_SKILL_UUID]:
        return None
    out[FIELD_AVAILABILITY_REVISION] = _positive_int(item.get(FIELD_AVAILABILITY_REVISION))
    return out


def sanitize_skipped_list(items: Any) -> list[dict[str, Any]]:
    """非流式 `skills_skipped` 数组 → 已清洗列表；字段缺失 / 非数组时为空。"""
    if not isinstance(items, list):
        return []
    return [clean for clean in (sanitize_skipped(item) for item in items) if clean]


def skill_skipped_chunk(items: list[dict[str, Any]]) -> ChatGenerationChunk | None:
    """把已清洗的跳过记录挂到空内容旁路 chunk；为空时返回 None。"""
    if not items:
        return None
    return ChatGenerationChunk(message=AIMessageChunk(content="", additional_kwargs={SKILL_SKIPPED_KEY: items}))


def skill_skipped_chunk_from_event(event: dict[str, Any]) -> ChatGenerationChunk | None:
    """流式 `skill_skipped` 事件 → 旁路 chunk（字段不合法时返回 None，不中断流）。"""
    clean = sanitize_skipped(event)
    return skill_skipped_chunk([clean]) if clean else None


def skill_skipped_chunks(event: dict[str, Any]) -> Iterator[tuple[ChatGenerationChunk, None]]:
    """`_iter_event_chunks` 的 `skill_skipped` 分支：合法时产出一个 `(chunk, None)`。"""
    if (chunk := skill_skipped_chunk_from_event(event)) is not None:
        yield (chunk, None)


def skipped_from_generate_data(data: dict[str, Any]) -> dict[str, Any]:
    """非流式响应体 → `additional_kwargs` 初值；无 `skills_skipped` 时为空 dict。"""
    skipped = sanitize_skipped_list(data.get(SKILLS_SKIPPED_FIELD))
    return {SKILL_SKIPPED_KEY: skipped} if skipped else {}


def skipped_kwargs(message: BaseMessage) -> dict[str, Any]:
    """非流式降级路径：从结果消息里取出跳过记录，转挂到补发的 chunk 上。"""
    items = (getattr(message, "additional_kwargs", None) or {}).get(SKILL_SKIPPED_KEY)
    return {SKILL_SKIPPED_KEY: items} if items else {}


def fallback_chunk(message: BaseMessage) -> ChatGenerationChunk:
    """流式首帧前失败、降级非流式后补发的单个 chunk：正文 + tool_calls + 跳过记录。

    结束原因、用量与思考块一并带上（P-040c）：降级后续写层同样要看 ``stop_reason``，用量环要真实 usage，
    下一轮要原样回传签名思考块；以前这三样在降级路径上都丢了。
    """
    tool_calls = getattr(message, "tool_calls", None) or []
    content = message.content or ""
    extra = skipped_kwargs(message)
    thinking_blocks = (getattr(message, "additional_kwargs", None) or {}).get(THINKING_BLOCKS_KEY)
    if thinking_blocks:
        extra = {**extra, THINKING_BLOCKS_KEY: thinking_blocks}
    chunk = AIMessageChunk(
        content=content,
        tool_calls=tool_calls,
        additional_kwargs=extra,
        response_metadata=dict(getattr(message, "response_metadata", None) or {}),
    )
    usage = getattr(message, "usage_metadata", None)
    if usage:
        chunk.usage_metadata = usage
    return ChatGenerationChunk(message=chunk)
