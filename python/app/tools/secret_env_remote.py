"""密钥环境变量用于 SSH 远端 oneshot 命令（0.4.5 §二十三）的 sidecar 侧：主机授权卡与重试。

值始终不经过 sidecar：宿主从钥匙串取值，经 SSH exec 通道的 stdin 送到远端。这里只处理宿主的
三个错误码——每台主机第一次使用返回 :data:`HOST_NOT_GRANTED`，由 :func:`grant_then_retry`
弹主机授权卡，用户确认后（卡片经宿主命令记录授权与白名单）重试一次；白名单外的变量
（:data:`NOT_ALLOWED`）与识别不出的远端 shell（:data:`SHELL_UNSUPPORTED`）原样回给模型。
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from app.agent.services.unattended_policy import current_unattended
from app.tools import ack_unsupported, ask_user_tool
from app.tools.ask_user_tool import SECRET_ENV_DECLINED, SECRET_ENV_GRANTED

#: 与宿主 `security::secret_env::remote::constants` 对齐。
HOST_NOT_GRANTED = "SECRET_ENV_REMOTE_HOST_NOT_GRANTED"
NOT_ALLOWED = "SECRET_ENV_REMOTE_NOT_ALLOWED"
SHELL_UNSUPPORTED = "SECRET_ENV_REMOTE_SHELL_UNSUPPORTED"
PROFILE_ID_TAG = "profile_id="
HOST_TAG = "host="

INPUT_KIND_SECRET_ENV_REMOTE_GRANT = "secret_env_remote_grant"
"""主机授权卡：前端按 ``profile_id`` 调宿主命令记录授权，回到 agent 的只有确认标记。"""

# 只接受确认标记作答，防止密钥被误填进回流模型的自由文本。
ask_user_tool._ACK_ONLY_MARKERS.setdefault(
    INPUT_KIND_SECRET_ENV_REMOTE_GRANT, frozenset({SECRET_ENV_GRANTED, SECRET_ENV_DECLINED})
)

_TAG_VALUE = r"([^\s\"'\\,;]+)"
_PROFILE_RE = re.compile(re.escape(PROFILE_ID_TAG) + _TAG_VALUE)
_HOST_RE = re.compile(re.escape(HOST_TAG) + _TAG_VALUE)

REMOTE_GRANT_UNPARSED = "{code}：宿主没有给出主机信息，无法请用户授权，命令未执行。"
REMOTE_GRANT_UNATTENDED = "{code}：无人值守模式下无法请用户授权把密钥送到 {host}，命令未执行。"
REMOTE_GRANT_TIMEOUT = "用户未在规定时间内处理主机授权卡片，视为拒绝，命令未执行。不要反复索取。"
REMOTE_GRANT_DECLINED = (
    "用户拒绝把 {names} 送到 {host}，命令未执行。不要绕过（不要把值写进命令或文件），改用其它方式或向用户说明。"
)
REMOTE_GRANT_PROMPT = "允许把密钥 {names} 送到 SSH 主机 {host} 执行命令？"

T = TypeVar("T")
AskFn = Callable[[str, str, dict[str, Any]], Awaitable[str | None]]


def is_remote_grant_required(error_text: str) -> bool:
    return HOST_NOT_GRANTED in error_text


def parse_target(error_text: str) -> tuple[str, str] | None:
    """从宿主错误里取出 ``(profile_id, host)``；缺任一项返回 ``None``。"""
    profile = _PROFILE_RE.search(error_text)
    host = _HOST_RE.search(error_text)
    if profile is None or host is None:
        return None
    return profile.group(1), host.group(1)


async def grant_then_retry(
    call: Callable[[], Awaitable[T]],
    error_text: str,
    names: list[str],
    ask: AskFn,
) -> T | str:
    """弹主机授权卡；用户确认后重试一次。返回字符串表示命令没有执行。"""
    target = parse_target(error_text)
    if target is None:
        return REMOTE_GRANT_UNPARSED.format(code=HOST_NOT_GRANTED)
    profile_id, host = target
    if current_unattended.get():
        return REMOTE_GRANT_UNATTENDED.format(code=HOST_NOT_GRANTED, host=host)
    joined = ", ".join(names)
    status = await ask(
        INPUT_KIND_SECRET_ENV_REMOTE_GRANT,
        REMOTE_GRANT_PROMPT.format(names=" / ".join(names), host=host),
        {"names": names, "profile_id": profile_id, "host": host},
    )
    if status is None:
        return REMOTE_GRANT_TIMEOUT
    if status == ack_unsupported.FRONTEND_UNSUPPORTED:
        return ack_unsupported.reply(card=INPUT_KIND_SECRET_ENV_REMOTE_GRANT, names=names, host=host)
    if status != SECRET_ENV_GRANTED:
        return REMOTE_GRANT_DECLINED.format(names=joined, host=host)
    return await call()
