"""text_file 入参解析：把常见的错误写法转成能直接照着改的说明。"""

from __future__ import annotations

from typing import Any, TypeVar

from pydantic import TypeAdapter, ValidationError

from app.llm.proxy.required_tool_args import INPUT_WRAPPER_KEY as INPUT_WRAPPER_KEY
from app.tools.tool_effects import EFFECT_NONE, file_effect_text
from app.tools.tool_errors import ToolArgumentError, validation_details

T = TypeVar("T")

TEXT_FILE_ACTIONS = "read / search / create / modify"
WRAPPED_ARGUMENTS_MESSAGE = (
    "参数被整体包进了 input 字段。text_file 的参数要直接平铺传入，"
    '例如 {"action": "read", "path": "a.txt"}，'
    '修改写成 {"action": "modify", "path": "a.txt", "old_text": "原文", "new_text": "新文"}，'
    '删除写成 {"action": "modify", "path": "a.txt", "delete_text": "要删的原文"}，'
    '不要写成 {"input": "..."}。'
)
MISSING_ACTION_MESSAGE = f"缺少参数 action，可选 {TEXT_FILE_ACTIONS}。"


def argument_error(detail: str) -> ToolArgumentError:
    """text_file 入参错误：校验发生在任何读写之前，说明里先写「副作用：无」，模型不必再核对文件。

    仍走异常通道：执行层据此记 ``TOOL_ARGUMENTS_INVALID``，重复失败守卫靠它拦住原样重试。
    """
    return ToolArgumentError(f"{file_effect_text(EFFECT_NONE)} {detail}")


def parse_text_file_request(adapter: TypeAdapter[T], action: str, kwargs: dict[str, Any]) -> T:
    if not action:
        raise argument_error(WRAPPED_ARGUMENTS_MESSAGE if INPUT_WRAPPER_KEY in kwargs else MISSING_ACTION_MESSAGE)
    try:
        return adapter.validate_python({"action": action, **kwargs})
    except ValidationError as error:
        # 这是入参校验：包成 ToolArgumentError，与工具内部其他校验失败区分开（后者不记为参数错误）。
        raise argument_error(validation_details(error)) from error
