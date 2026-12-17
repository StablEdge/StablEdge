"""工具参数错误的 agent 层入口：实现在 ``app.tools.tool_errors``（工具层也要抛，不能反向依赖 agent）。"""

from __future__ import annotations

from app.tools.tool_errors import ARGUMENT_ERROR_MAX_ITEMS as ARGUMENT_ERROR_MAX_ITEMS
from app.tools.tool_errors import ARGUMENT_ERROR_PREFIX as ARGUMENT_ERROR_PREFIX
from app.tools.tool_errors import ARGUMENT_ERROR_SUFFIX as ARGUMENT_ERROR_SUFFIX
from app.tools.tool_errors import EMPTY_ARGS_ESCALATE_FROM as EMPTY_ARGS_ESCALATE_FROM
from app.tools.tool_errors import EMPTY_ARGS_MAX_CONSECUTIVE as EMPTY_ARGS_MAX_CONSECUTIVE
from app.tools.tool_errors import TOOL_ARGUMENTS_EMPTY as TOOL_ARGUMENTS_EMPTY
from app.tools.tool_errors import TOOL_ARGUMENTS_INVALID as TOOL_ARGUMENTS_INVALID
from app.tools.tool_errors import TOOLS_REQUIRING_ARGS as TOOLS_REQUIRING_ARGS
from app.tools.tool_errors import ToolArgumentError as ToolArgumentError
from app.tools.tool_errors import describe_tool_error as describe_tool_error
from app.tools.tool_errors import empty_arguments_message as empty_arguments_message
from app.tools.tool_errors import is_argument_error as is_argument_error
from app.tools.tool_errors import validation_details as validation_details
