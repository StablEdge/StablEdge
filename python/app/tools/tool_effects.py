"""写类工具失败回执里的副作用状态。

失败回执先说清这次调用有没有改动文件或执行命令，再给原因：模型据此决定能否原样重试。
没有这个状态时，模型容易把"写入超时"当成"没写"再写一遍，或把"被拒绝"当成"可能写了"去反复核对。
借鉴自 dsh-ops 的 ``effectState``（见 ``docs/ability/工具层Token效率改进方案.md``）。
"""

from __future__ import annotations

from typing import Literal

import httpx

EffectState = Literal["none", "unknown"]

EFFECT_NONE: EffectState = "none"
EFFECT_UNKNOWN: EffectState = "unknown"

_ERROR_PREFIX = "Error"
_REASON_SEPARATOR = ": "

#: 网关已作出响应、但响应码说明请求被拒或参数不对：服务端没有执行写入。
_CLIENT_ERROR_MIN = 400
_CLIENT_ERROR_MAX = 499

_FILE_EFFECT_TEXT: dict[EffectState, str] = {
    EFFECT_NONE: "[副作用：无，文件未改动]",
    EFFECT_UNKNOWN: "[副作用：未知，写入可能已生效；先用 text_file.read 核对当前内容，再决定是否重试]",
}
_COMMAND_EFFECT_TEXT: dict[EffectState, str] = {
    EFFECT_NONE: "[副作用：无，命令未执行]",
    EFFECT_UNKNOWN: "[副作用：未知，命令可能已部分执行；先检查它的产物或状态，再决定是否重跑]",
}


def file_effect_text(effect: EffectState) -> str:
    """文件副作用状态短句本身（不带 ``Error`` 头），给自带回执格式的出口（如参数错误）拼接。"""
    return _FILE_EFFECT_TEXT[effect]


def classify_effect(error: BaseException) -> EffectState:
    """按异常判断请求是否可能已在网关侧生效：连不上或被 4xx 拒绝算无副作用，其余算未知。"""
    if isinstance(error, httpx.ConnectError):
        return EFFECT_NONE
    if isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        return EFFECT_NONE if _CLIENT_ERROR_MIN <= status <= _CLIENT_ERROR_MAX else EFFECT_UNKNOWN
    return EFFECT_UNKNOWN


def file_effect_error(effect: EffectState, message: str) -> str:
    """文件写入失败回执：以 ``Error`` 开头（前端卡片与执行层据此判失败），副作用状态写在原因之前。

    ``Error xxx: 原因`` 形式的消息把状态插在第一个冒号后，保留原有的定位文字；其余消息补上 ``Error:``。
    """
    state = _FILE_EFFECT_TEXT[effect]
    head, sep, reason = message.partition(_REASON_SEPARATOR)
    if message.startswith(_ERROR_PREFIX) and sep:
        return f"{head}{sep}{state} {reason}"
    return f"{_ERROR_PREFIX}{_REASON_SEPARATOR}{state} {message}"


def command_effect_error(effect: EffectState, message: str) -> str:
    """命令执行失败回执，沿用 terminal 的 ``[error]`` 前缀。"""
    return f"[error] {_COMMAND_EFFECT_TEXT[effect]} {message}"
