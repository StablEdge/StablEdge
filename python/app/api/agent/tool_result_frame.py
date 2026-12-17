"""`tool_result` 帧的结果字段：``output``（及单条超限时的 ``model_content``），外加结构化的附带字段。

流层三个出口（执行过的 ``tool_end``、抛异常的 ``tool_error``、没执行的 ``unexecuted_tool_result``）
统一从这里取字段，帧结构只在一处定。

- ``shell_outcome``：``terminal`` 工具结果末尾那行 ``[shell_end …]`` 的结构化版本，与宿主 outcome 同形
  （键名见 ``SHELL_END_LINE_*``）。只认 sidecar 自己追加的**最后一行**：命令输出里自带的同形文字排在它前面，
  不会被当成结束原因。没有这一行（老宿主、非终端工具）时不带该字段，帧与以前逐字节一致。
  前端优先读它，历史回放仍解析文本行。
- ``executed``：只有没真正执行的调用（网关 / 门禁 / 无人值守拦截、用户拒绝等，走 ``unexecuted_tool_result``）带，
  值为 ``False``；执行过的结果不带，帧与以前逐字节一致。前端据此把卡片状态定为「未执行」。
  字段名取值单一来源 ``src-tauri/src/ipc/constants/tool_result_frame.rs``（经 codegen:ipc 生成）。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.repaired_arguments import with_call_notices
from app.cli.constants import TERMINAL_TOOL_NAME
from app.ipc.generated_constants import SHELL_END_LINE_FRAME_FIELD, TOOL_RESULT_FRAME_EXECUTED_FIELD
from app.tools.shell_outcome import Outcome, parse_shell_end_line

from .stream_chunks import tool_result_output_fields

TOOL_RESULT_EXECUTED_FIELD = TOOL_RESULT_FRAME_EXECUTED_FIELD


def shell_outcome_of(tool_name: str, raw_output: str) -> Outcome | None:
    """终端工具结果最后一个非空行若是 ``[shell_end …]``，返回它的结构化版本。"""
    if tool_name != TERMINAL_TOOL_NAME:
        return None
    tail = raw_output.rstrip().rpartition("\n")[2]
    return parse_shell_end_line(tail)


def tool_result_frame_fields(
    tool_name: str,
    raw_output: str,
    metadata: Mapping[str, Any] | None = None,
    tool_args: object = None,
    *,
    notices: bool = False,
    escape_rules: bool = True,
) -> dict[str, Any]:
    """``tool_result`` 帧里与结果相关的字段。

    *notices* 为真时（执行成功的出口）正文前加参数改写提示（``with_call_notices``）；结束原因取自工具
    原始输出，与提示无关。
    """
    shown = with_call_notices(raw_output, metadata, tool_name, tool_args) if notices else raw_output
    fields: dict[str, Any] = dict(tool_result_output_fields(shown, escape_rules=escape_rules))
    outcome = shell_outcome_of(tool_name, raw_output)
    if outcome is not None:
        fields[SHELL_END_LINE_FRAME_FIELD] = outcome
    return fields


def unexecuted_result_fields(tool_name: str, raw_output: str) -> dict[str, Any]:
    """``unexecuted_tool_result`` 事件对应的帧字段：回执是系统写的，不转义规则标签，并标上未执行。

    该事件只由 tool_node 对「没真正调用工具」的结果补发，事件本身就是未执行的证据，不再看 payload。
    """
    fields = tool_result_frame_fields(tool_name, raw_output, escape_rules=False)
    fields[TOOL_RESULT_EXECUTED_FIELD] = False
    return fields
