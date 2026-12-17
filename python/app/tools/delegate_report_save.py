"""``subagent_tool(action="save_report", worker_id=...)``：把本对话的一份子代理报告存入项目。

报告文件只给所属对话读（别的对话读会得到 ``SUBAGENT_REPORT_OTHER_THREAD``）。存到项目
``docs/subagent-reports/<标题>.md`` 后就是普通项目文件，别的对话按普通文件读取。

- 只能存本对话的报告：``thread_id`` 取当前轮的主对话，模型传不进别的对话或路径；
- 宿主 ``/secure/subagent-report/save`` 与报告卡片「存入项目」同一套逻辑：写入走文件网关，
  记入「本对话改动」可撤销；同名追加 ``-2``、``-3``；
- Chat 模式不写盘，直接拒绝。
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from app.tools.delegate_admin import subagent_error

#: 本动作自己的错误码（宿主侧 ``SUBAGENT_REPORT_*`` 原样透传，见 docs/error-codes.md）。
ERR_WORKER_ID_REQUIRED = "worker_id_required"
ERR_SAVE_AGENT_ONLY = "save_report_agent_only"
#: 宿主没有给出结构化错误码时（网关不通、超时、非 JSON 错误体）用的码，与宿主同名。
ERR_SAVE_FAILED = "SUBAGENT_REPORT_SAVE_FAILED"
_ERROR_TEXT_MAX_CHARS = 600
_CHAT_MODE_KEY = "chat_mode"
_CHAT_MODE_CHAT = "chat"


def _proxy() -> Any:
    from app.config import config as app_config
    from app.security_proxy import RustSecurityProxy

    return RustSecurityProxy(app_config.rust_security_url)


def _describe_failure(error: BaseException) -> tuple[str, str]:
    """宿主失败 → ``(code, message)``；任何异常都不会得到空的原因。"""
    if isinstance(error, httpx.HTTPStatusError):
        response = error.response
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict) and body.get("code"):
            return str(body["code"]), str(body.get("message") or response.reason_phrase)
        text = response.text.strip()[:_ERROR_TEXT_MAX_CHARS] or response.reason_phrase
        return ERR_SAVE_FAILED, f"HTTP {response.status_code}: {text}"
    if isinstance(error, httpx.TimeoutException):
        return ERR_SAVE_FAILED, f"宿主没有及时响应（{type(error).__name__}），请稍后重试"
    return ERR_SAVE_FAILED, str(error).strip() or type(error).__name__


async def save_report(parent_thread_id: str, worker_id: str, meta: dict[str, Any]) -> str:
    """存入成功返回 ``{"saved": true, "path", "relative_path", "hint"}``，失败返回结构化错误。"""
    if meta.get(_CHAT_MODE_KEY) == _CHAT_MODE_CHAT:
        return subagent_error(ERR_SAVE_AGENT_ONLY, "save_report 会写项目文件，只能在 Agent 会话里用")
    worker_id = worker_id.strip()
    if not worker_id:
        return subagent_error(ERR_WORKER_ID_REQUIRED, "save_report 必须提供 worker_id（报告所属子代理的 worker_id）")
    try:
        data = await _proxy().subagent_report_save(thread_id=parent_thread_id, worker_id=worker_id)
    except Exception as error:  # 宿主任何失败都要带码回给模型
        code, message = _describe_failure(error)
        return subagent_error(code, message)
    relative_path = str(data.get("relative_path") or "")
    return json.dumps(
        {
            "saved": True,
            "path": str(data.get("path") or ""),
            "relative_path": relative_path,
            "hint": f"已存为项目文件 {relative_path}，别的对话可以按普通项目文件读取；会出现在「本对话改动」里，可撤销。",
        },
        ensure_ascii=False,
    )
