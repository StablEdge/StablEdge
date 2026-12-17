"""插件工具的凭据脱敏：运行时 ToolMessage、事件流与落库用的是同一个函数。

插件结果和参数可能带用户的 token / secret，不能原文落库。以前只在流层（``stream_chunks``）脱敏，
运行时发给模型的 ToolMessage 是原文，下一轮由落库段落重建的历史与轮内字节不同，缓存前缀断开。
所以运行时也用 ``sanitize_tool_output``：同一份原始输出、同一个函数，两边逐字节一致。

只遮凭据（``redact_credentials``），不遮邮箱：联系人邮箱是插件的业务数据，模型要看得到。日志、遥测、
错误上报等其他出口仍用 ``redact_sensitive``。

执行参数不脱敏（插件要拿用户贴的原值去调用），所以参数里出现凭据形状的那一轮，落库的 input /
wire_args 是脱敏版、轮内是原文，下一轮前缀漂移一次；``note_redacted_call`` 为此留一条 debug 日志。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from app.agent.services.nul_text import strip_nul
from app.logging_redaction import REDACTED, redact_credentials
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME

__all__ = [
    "PLUGIN_TOOL_NAMES",
    "model_tool_output",
    "note_redacted_call",
    "redact_tool_value",
    "sanitize_tool_output",
]

logger = logging.getLogger(__name__)

PLUGIN_TOOL_NAMES = frozenset({PLUGIN_WORKSPACE_TOOL_NAME, PLUGIN_WORKER_TOOL_NAME})
# 键名只认带凭据前缀的 *key：单独的 ``key`` 是插件业务字段（pc.key 的按键名、配置键、i18n 键），
# 整值换成 [REDACTED] 后落库，下一轮模型照着历史把 [REDACTED] 当按键发出去。
# 值里真有凭据（sk-…、Bearer …、ghp_/github_pat_/glpat- 等平台令牌，前缀见
# ``logging_constants.PLATFORM_TOKEN_PREFIXES``）仍由 ``redact_credentials`` 按值形状遮掉，与字段名无关。
_SENSITIVE_FIELD_RE = re.compile(
    r"^(?:authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|"
    r"backend[_-]?token|auth[_-]?token|token|secret|password|"
    r"(?:x[_-])?(?:api|secret|private|access|client|signing|encryption)[_-]?key)$",
    re.IGNORECASE,
)
_REDACTED_CALL_NOTE = "plugin call %s (%s): wire_args redacted, next-turn prefix will drift once"


def redact_tool_value(value: Any) -> Any:
    """递归清理凭据：敏感键名整值替换，字符串里的凭据形状按 ``redact_credentials`` 替换。"""
    if isinstance(value, dict):
        return {
            str(key): REDACTED if _SENSITIVE_FIELD_RE.fullmatch(str(key)) else redact_tool_value(item)
            for key, item in value.items()
        }
    if isinstance(value, list | tuple):
        return [redact_tool_value(item) for item in value]
    if isinstance(value, str):
        return redact_credentials(value)
    return value


def sanitize_tool_output(raw: str) -> str:
    """插件工具回执脱敏：JSON 按结构清理后重新序列化，非 JSON 按文本清理。"""
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return redact_credentials(raw)
    return json.dumps(redact_tool_value(parsed), ensure_ascii=False)


def model_tool_output(tool_name: str, output: Any) -> str:
    """工具返回值 → ToolMessage 正文（剥 NUL）；插件工具先脱敏，与事件流落库的那份同源。

    事件流先脱敏、后在 ``_truncate_tool_output`` 里剥 NUL，这里同序：原文里的 NUL 会让 JSON 解析失败、
    改走文本脱敏，先剥再解析两边结果就不同。
    """
    if isinstance(output, str):
        text = sanitize_tool_output(output) if tool_name in PLUGIN_TOOL_NAMES else output
        return strip_nul(text)
    if output is None:
        return ""
    try:
        text = json.dumps(output, ensure_ascii=False)
    except TypeError:
        text = strip_nul(str(output))
    return sanitize_tool_output(text) if tool_name in PLUGIN_TOOL_NAMES else text


def note_redacted_call(call_id: Any, tool_name: str, args: Any) -> bool:
    """插件调用参数被脱敏改动时记一条 debug（不打参数原文）：这一轮落库的调用与轮内不同。返回是否改动。"""
    if tool_name not in PLUGIN_TOOL_NAMES or not args or redact_tool_value(args) == args:
        return False
    logger.debug(_REDACTED_CALL_NOTE, call_id, tool_name)
    return True
