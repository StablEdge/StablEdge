"""主对话运行中插话：``POST /steer``（排队消息 ↑）。

宿主命令 ``agent_thread_steer`` 转发到这里；只认本机回环 + shutdown token。

- ``probe=false``：投递。流还活着时挂进收件箱、``accepted=true``；流已结束 ``accepted=false``，
  前端照常在轮末按普通消息发。
- ``probe=true``：只查。断流后前端还原挂起项前调用，``already_applied=true`` 时带回当时注入的
  正文与 definitionState，前端补写插话段，不再重发。

两种调用遇到已注入过的 ``steer_id`` 都返回 ``already_applied``：以 sidecar 为准，绝不注入两次。

``kind="peer"``：Host 把另一条对话的 ``conversation(delivery="steer")`` 来信投进来，``steer_id`` 是
认领 id、``text`` 是 Host 渲染好的 ``<peer-message>``、``peer_messages`` 是气泡用的视图。来信不是
用户发言，不给 sleep 打「用户来过消息」的标记。
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.agent import user_steer
from app.api.transport import require_host_internal
from app.tools.sleep_background import note_user_message

router = APIRouter()


class UserSteerRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    steer_id: str = Field(min_length=1, max_length=user_steer.USER_STEER_ID_MAX_CHARS)
    text: str = ""
    probe: bool = False
    kind: Literal["user", "peer"] = user_steer.KIND_USER
    peer_messages: list[dict[str, Any]] = Field(default_factory=list)


def steer_payload(result: user_steer.PostResult) -> dict[str, Any]:
    """``data`` 字段：``accepted`` / ``outcome`` 恒有；已注入时附带 ``already_applied`` 与当时的内容。"""
    data: dict[str, Any] = {"accepted": result.accepted, "outcome": result.outcome}
    if result.applied is not None:
        data["already_applied"] = True
        data.update(result.applied.payload())
    return data


@router.post("/steer")
async def steer_thread(req: UserSteerRequest, request: Request) -> dict[str, Any]:
    require_host_internal(request)
    if req.probe:
        result = user_steer.probe(req.thread_id, req.steer_id)
    elif req.kind == user_steer.KIND_PEER:
        result = user_steer.post_peer(req.thread_id, req.steer_id, req.text, req.peer_messages)
    else:
        result = user_steer.post(req.thread_id, req.steer_id, req.text)
        if result.accepted:
            note_user_message(req.thread_id)
    return {"success": True, "data": steer_payload(result)}
