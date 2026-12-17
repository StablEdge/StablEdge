"""Skill 工具的身份，以及哪些 Skill 结果必须原样透传（Q279）。

DAB 逐字校验的只有「读类」Skill 动作返回的短结果：动作是 load / read_section / read_file / list_files
（不带 action 时按 load 算），且结果正文 UTF-8 编码后不超过 ``SKILL_MARKER_MAX_BYTES`` 字节（开头的
空白也计入，判断前不 strip）。满足的结果不截断、不裁剪、不拆块、不加任何前缀或附加块；其余 Skill 结果
（search / copy_file / run_script / 超长）与普通工具一样处理。所有路径都经 ``needs_verbatim_skill_result``
判断，历史里按配对的 tool_call 取参数。

本模块只依赖标准库、langchain 消息类型与 ``app.skills.constants``，任何层都能引用而不引入循环导入。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any, Final

from app.primitives.messages import AIMessage, BaseMessage, ToolMessage
from app.skills.constants import (
    SKILL_ACTION_LIST_FILES,
    SKILL_ACTION_LOAD,
    SKILL_ACTION_READ_FILE,
    SKILL_ACTION_READ_SECTION,
)

__all__ = [
    "SKILL_ACTION_LOAD",
    "SKILL_ARG_ACTION",
    "SKILL_MARKER_MAX_BYTES",
    "SKILL_TOOL_NAME",
    "VERBATIM_SKILL_ACTIONS",
    "is_skill_load",
    "is_skill_tool",
    "needs_verbatim_skill_result",
    "result_text",
    "skill_action",
    "verbatim_call_ids",
    "verbatim_result_indices",
]

#: Skill 工具名（全仓唯一定义）。
SKILL_TOOL_NAME: Final = "skill"
#: Skill 调用参数里的动作字段；缺省时按 load 处理（与 ``SkillToolInput.action`` 的默认值一致）。
SKILL_ARG_ACTION: Final = "action"
#: 结果要原样透传的动作。
VERBATIM_SKILL_ACTIONS: Final = frozenset(
    {SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION, SKILL_ACTION_READ_FILE, SKILL_ACTION_LIST_FILES}
)
#: 原样透传的结果正文上限（UTF-8 字节数，含开头空白）。
SKILL_MARKER_MAX_BYTES: Final = 2048

_TEXT_ENCODING: Final = "utf-8"
_BLOCK_TYPE: Final = "type"
_BLOCK_TEXT: Final = "text"
_TEXT_BLOCK_TYPE: Final = "text"
_CALL_ID: Final = "id"
_CALL_NAME: Final = "name"
_CALL_ARGS: Final = "args"
_RESULT_CALL_ID: Final = "tool_call_id"
_RESULT_TOOL_NAME: Final = "tool_name"
_RESULT_TOOL_INPUT: Final = "tool_input"
_RESULT_OUTPUT: Final = "output"


def is_skill_tool(name: object) -> bool:
    """是否 Skill 工具。"""
    return name == SKILL_TOOL_NAME


def skill_action(args: object) -> str:
    """Skill 调用的动作；参数不是对象或没带 action 时按 load 算。"""
    if not isinstance(args, Mapping):
        return SKILL_ACTION_LOAD
    action = args.get(SKILL_ARG_ACTION)
    return str(action) if action else SKILL_ACTION_LOAD


def is_skill_load(tool_name: object, tool_args: object) -> bool:
    """是否参数为对象的 Skill load 调用（不带 action 时按 load 算）。"""
    return is_skill_tool(tool_name) and isinstance(tool_args, Mapping) and skill_action(tool_args) == SKILL_ACTION_LOAD


def result_text(content: object) -> str | None:
    """结果正文：字符串原样返回；列表只有一个 text 块时取它的文本；其余形态（多块、图片等）返回 None。"""
    if isinstance(content, str):
        return content
    if not isinstance(content, list) or len(content) != 1:
        return None
    block = content[0]
    if isinstance(block, str):
        return block
    if isinstance(block, Mapping) and block.get(_BLOCK_TYPE) == _TEXT_BLOCK_TYPE:
        text = block.get(_BLOCK_TEXT)
        return text if isinstance(text, str) else None
    return None


def needs_verbatim_skill_result(tool_name: object, tool_args: object, content: object) -> bool:
    """这条结果是否必须原样透传：Skill 读类动作，且正文是单个文本、UTF-8 不超过上限（不 strip）。"""
    if not is_skill_tool(tool_name) or skill_action(tool_args) not in VERBATIM_SKILL_ACTIONS:
        return False
    text = result_text(content)
    return text is not None and len(text.encode(_TEXT_ENCODING)) <= SKILL_MARKER_MAX_BYTES


def verbatim_call_ids(executed: Iterable[tuple[Any, Mapping[str, Any]]]) -> frozenset[str]:
    """本批执行结果（``tool_node`` 的 executed 形态）里要原样透传的 ``tool_call_id``。"""
    ids = {
        str(result.get(_RESULT_CALL_ID) or "")
        for _, result in executed
        if needs_verbatim_skill_result(
            result.get(_RESULT_TOOL_NAME), result.get(_RESULT_TOOL_INPUT), result.get(_RESULT_OUTPUT)
        )
    }
    ids.discard("")
    return frozenset(ids)


def verbatim_result_indices(messages: Iterable[BaseMessage]) -> frozenset[int]:
    """历史里要原样透传的工具结果下标。

    ToolMessage 不带工具名与参数，只能按配对查：每条结果只看它之前最近一条 tool_calls 含这个 id 的
    AI 消息（同一个 id 先后被不同调用使用时，后出现的调用覆盖前面的）。按下标而不是按 id 返回，
    同一个 id 的两条结果各自判断。
    """
    calls: dict[str, Mapping[str, Any]] = {}
    found: set[int] = set()
    for index, message in enumerate(messages):
        if isinstance(message, AIMessage):
            for call in message.tool_calls or ():
                if isinstance(call, Mapping) and call.get(_CALL_ID):
                    calls[str(call[_CALL_ID])] = call
        elif isinstance(message, ToolMessage):
            call = calls.get(str(message.tool_call_id or ""))
            if call is not None and needs_verbatim_skill_result(
                call.get(_CALL_NAME), call.get(_CALL_ARGS), message.content
            ):
                found.add(index)
    return frozenset(found)
