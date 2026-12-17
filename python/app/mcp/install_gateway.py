"""``/secure/mcp/install/{preview,commit}`` 的客户端（纯 Python，不 import langchain / langgraph）。

宿主响应外层是 ``{status: "ok", …}`` / ``{status: "error", error_code, message}``；鉴权失败等网关层
错误仍是 4xx。传输、宿主不可用、结构化 4xx 体的处理复用 :class:`app.mcp.gateway.McpGateway`。

Q359：弹卡前先 ``register_approval`` 登记宿主审批票据；commit 另带 ``turn_id`` / ``gate_thread_id``。
Q398：登记也带 ``gate_thread_id``（与 commit 同源），外部任务会话在登记时即被宿主拒绝，不弹卡。
票据核验被拒（403 ``GatewayError``）与外部会话拒绝（``LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED``）标
``rejected``，由工具附「不要重试」的处置提示（:mod:`app.install_approval.rejection`）。
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any

from app.mcp.errors import LOCAL_MCP_PROTOCOL_ERROR
from app.mcp.gateway import McpGateway, PostJson, default_gateway
from app.mcp.gateway_errors import (
    UNPARSEABLE_MESSAGE,
    GatewayUnavailable,
    call_failure,
    error_code_of,
    unavailable_failure,
)
from app.mcp.install_constants import (
    INSTALL_STATUS_ERROR,
    INSTALL_STATUS_KEY,
    INSTALL_STATUS_OK,
    MCP_INSTALL_TIMEOUT_SECONDS,
    ROUTE_MCP_INSTALL_APPROVAL,
    ROUTE_MCP_INSTALL_COMMIT,
    ROUTE_MCP_INSTALL_PREVIEW,
)

logger = logging.getLogger(__name__)

_UNKNOWN_STATUS_MESSAGE = "宿主返回了未知的安装状态。"


@dataclass(frozen=True, slots=True)
class InstallResult:
    ok: bool
    #: ``status=ok`` 时的业务字段（不含 status）。
    data: dict[str, Any] = field(default_factory=dict)
    code: str = ""
    message: str = ""
    #: 宿主的不可重试拒绝（审批票据 / 外部会话）：``code`` 原样保留，``reason`` 是宿主给的原因码。
    rejected: bool = False
    reason: str | None = None


def parse_install_result(data: Any) -> InstallResult:
    # 包外依赖在函数里懒加载（包结构约束，见 test_mcp_structure）。
    from app.install_approval.rejection import host_rejection

    if not isinstance(data, dict):
        return InstallResult(ok=False, code=LOCAL_MCP_PROTOCOL_ERROR, message=UNPARSEABLE_MESSAGE)
    status = str(data.get(INSTALL_STATUS_KEY) or "")
    if status == INSTALL_STATUS_OK:
        return InstallResult(ok=True, data={key: value for key, value in data.items() if key != INSTALL_STATUS_KEY})
    if (rejection := host_rejection(data)) is not None:
        code, reason = rejection
        return InstallResult(ok=False, code=code, message=str(data.get("message") or ""), rejected=True, reason=reason)
    if status == INSTALL_STATUS_ERROR or error_code_of(data):
        code = error_code_of(data) or LOCAL_MCP_PROTOCOL_ERROR
        return InstallResult(ok=False, code=code, message=str(data.get("message") or ""))
    return InstallResult(ok=False, code=LOCAL_MCP_PROTOCOL_ERROR, message=_UNKNOWN_STATUS_MESSAGE)


def preview_body(thread_id: str, mcp_servers: dict[str, Any]) -> dict[str, Any]:
    """有人值守才会发请求，所以请求体里从不带 ``unattended``。"""
    return {"thread_id": thread_id, "mcp_servers": mcp_servers}


def commit_body(
    thread_id: str, preview_token: str, approval_id: str, decision: str, turn_id: str = ""
) -> dict[str, Any]:
    from app.install_approval.ticket import with_commit_claim

    body: dict[str, Any] = {
        "thread_id": thread_id,
        "preview_token": preview_token,
        "approval": {"approval_id": approval_id, "decision": decision},
    }
    return with_commit_claim(body, turn_id)


class McpInstallGateway:
    """两条安装路由的薄客户端；*post* 可注入假实现做单测。"""

    def __init__(self, base_url: str = "", post: PostJson | None = None, gateway: McpGateway | None = None) -> None:
        self._gateway = gateway or McpGateway(base_url, post)

    @property
    def available(self) -> bool:
        return self._gateway.available

    async def _send(self, route: str, body: dict[str, Any]) -> InstallResult:
        try:
            data = await self._gateway._request(route, body, MCP_INSTALL_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except GatewayUnavailable as unavailable:
            code, message = unavailable_failure(unavailable)
            return InstallResult(ok=False, code=code, message=message)
        except Exception as error:
            code, message = call_failure(error)
            return InstallResult(ok=False, code=code, message=message)
        return parse_install_result(data)

    async def preview(self, thread_id: str, mcp_servers: dict[str, Any]) -> InstallResult:
        return await self._send(ROUTE_MCP_INSTALL_PREVIEW, preview_body(thread_id, mcp_servers))

    async def register_approval(
        self, approval_id: str, thread_id: str, preview_token: str, gate_thread_id: str = ""
    ) -> InstallResult:
        """弹卡前登记宿主票据；``ok=False`` 时不要弹卡。宿主不可达也按失败处理（fail closed）。

        *gate_thread_id* 与 commit 的同源（``gate_thread_id()``），空串不发；宿主缺省按 ``thread_id`` 判来源。
        """
        from app.install_approval.ticket import parse_registration, registration_body
        from app.issues_gate.gate_thread import GATE_THREAD_ID_FIELD

        body = registration_body(approval_id, thread_id, preview_token)
        if gate_thread_id:
            body[GATE_THREAD_ID_FIELD] = gate_thread_id
        try:
            data = await self._gateway._request(ROUTE_MCP_INSTALL_APPROVAL, body, MCP_INSTALL_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("MCP install approval registration failed: %s", type(error).__name__)
            data = None
        ok, code, message, reason = parse_registration(data)
        if ok:
            return InstallResult(ok=True)
        if code:
            return InstallResult(ok=False, code=code, message=message, rejected=True, reason=reason)
        return InstallResult(ok=False, code=LOCAL_MCP_PROTOCOL_ERROR, message=message)

    async def commit(
        self, thread_id: str, preview_token: str, approval_id: str, decision: str, turn_id: str = ""
    ) -> InstallResult:
        body = commit_body(thread_id, preview_token, approval_id, decision, turn_id)
        return await self._send(ROUTE_MCP_INSTALL_COMMIT, body)


_override: McpInstallGateway | None = None


def set_install_gateway_for_tests(gateway: McpInstallGateway | None) -> None:
    global _override
    _override = gateway


def install_gateway() -> McpInstallGateway:
    """共用进程内的 MCP 网关客户端（同一宿主地址）。"""
    if _override is not None:
        return _override
    return McpInstallGateway(gateway=default_gateway())
