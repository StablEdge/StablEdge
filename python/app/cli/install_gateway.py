"""``/secure/cli/install/{preview,commit}`` 的客户端（纯 Python，不 import langchain / langgraph）。

宿主响应外层是 ``{status: "ok", …}`` / ``{status: "error", error_code, message, partial_install_hint?}``；
鉴权失败等网关层错误仍是 4xx。传输与结构化 4xx 体的处理复用 :class:`app.mcp.gateway.McpGateway`
（同一宿主地址与令牌）。宿主之外的失败（不可达、超时、返回体不认识）一律折成 ``LOCAL_CLI_INSTALL_FAILED``。

commit 期间连接断开或等待超时时，安装器可能已经跑了一半：结果带 ``partial_install``。commit 等多久由调用方按来源给
（:func:`commit_timeout_seconds`）。

Q359：弹卡前先 ``register_approval`` 登记宿主审批票据；commit 另带 ``turn_id`` / ``gate_thread_id``。
票据核验被拒（403 ``GatewayError``）与执行封顶拒绝（``ISSUE_EXEC_CAP_DENIED``）原样保留错误码并标
``rejected``，由工具附「不要重试」的处置提示（:mod:`app.install_approval.rejection`）。
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any

from app.cli.errors import CLI_INSTALL_ERROR_CODES, LOCAL_CLI_INSTALL_FAILED
from app.cli.install_constants import (
    CLI_INSTALL_APPROVAL_TIMEOUT_SECONDS,
    CLI_INSTALL_COMMIT_TIMEOUT_SECONDS,
    CLI_INSTALL_COMMIT_TIMEOUT_SECONDS_BY_SOURCE,
    CLI_INSTALL_PREVIEW_TIMEOUT_SECONDS,
    INSTALL_STATUS_ERROR,
    INSTALL_STATUS_KEY,
    INSTALL_STATUS_OK,
    NPM_MODE_GLOBAL,
    PARTIAL_INSTALL_HINT_KEY,
    ROUTE_CLI_INSTALL_APPROVAL,
    ROUTE_CLI_INSTALL_COMMIT,
    ROUTE_CLI_INSTALL_PREVIEW,
    SOURCE_NPM,
)
from app.install_approval.rejection import host_rejection
from app.install_approval.ticket import parse_registration, registration_body, with_commit_claim
from app.issues_gate.gate_thread import with_gate_thread
from app.mcp.gateway import McpGateway, PostJson, default_gateway
from app.mcp.gateway_errors import GatewayUnavailable, error_code_of

logger = logging.getLogger(__name__)

_UNKNOWN_STATUS_MESSAGE = "宿主返回了未知的安装状态。"
_UNPARSEABLE_MESSAGE = "宿主返回了无法解析的结果。"
_UNAVAILABLE_MESSAGE = "本地 CLI 安装暂不可用（宿主未响应）。"
_COMMIT_LOST_MESSAGE = "等待宿主完成安装时连接中断或超时，安装可能没有完成。"


@dataclass(frozen=True, slots=True)
class CliInstallResult:
    ok: bool
    #: ``status=ok`` 时的业务字段（不含 status）。
    data: dict[str, Any] = field(default_factory=dict)
    code: str = ""
    message: str = ""
    #: 安装可能被中断、留下没装完的文件。
    partial_install: bool = False
    #: 宿主的不可重试拒绝（审批票据 / 执行封顶）：``code`` 原样保留，``reason`` 是宿主给的原因码。
    rejected: bool = False
    reason: str | None = None


def parse_install_result(data: Any) -> CliInstallResult:
    if not isinstance(data, dict):
        return CliInstallResult(ok=False, code=LOCAL_CLI_INSTALL_FAILED, message=_UNPARSEABLE_MESSAGE)
    status = str(data.get(INSTALL_STATUS_KEY) or "")
    if status == INSTALL_STATUS_OK:
        return CliInstallResult(ok=True, data={key: value for key, value in data.items() if key != INSTALL_STATUS_KEY})
    if (rejection := host_rejection(data)) is not None:
        code, reason = rejection
        return CliInstallResult(
            ok=False, code=code, message=str(data.get("message") or ""), rejected=True, reason=reason
        )
    if status == INSTALL_STATUS_ERROR or error_code_of(data):
        code = error_code_of(data)
        known = code in CLI_INSTALL_ERROR_CODES
        return CliInstallResult(
            ok=False,
            code=code if known else LOCAL_CLI_INSTALL_FAILED,
            message=str(data.get("message") or ""),
            partial_install=data.get(PARTIAL_INSTALL_HINT_KEY) is True,
        )
    return CliInstallResult(ok=False, code=LOCAL_CLI_INSTALL_FAILED, message=_UNKNOWN_STATUS_MESSAGE)


def commit_timeout_seconds(source: str) -> float:
    """commit 请求等宿主多久：按来源查表，没列的来源用默认值。"""
    return CLI_INSTALL_COMMIT_TIMEOUT_SECONDS_BY_SOURCE.get(source, CLI_INSTALL_COMMIT_TIMEOUT_SECONDS)


def request_may_have_started(error: Exception) -> bool:
    """请求是否可能已到达宿主：没有宿主端口、连不上时肯定没开始安装，其余（读超时、连接中断、宿主 5xx）都算可能已开始。"""
    import httpx

    cause: BaseException | None = error.__cause__ if isinstance(error, GatewayUnavailable) else error
    return cause is not None and not isinstance(cause, httpx.ConnectError)


def preview_body(thread_id: str, name: str, source: str, package: str, npm_mode: str | None) -> dict[str, Any]:
    """有人值守才会发请求，所以请求体里从不带 ``unattended``；``npm_mode`` 只在 npm 来源时带。

    Q400：与 commit 同源带 ``gate_thread_id``（有作用域才写），宿主据此对外部任务会话直接拒绝。
    """
    body: dict[str, Any] = {"thread_id": thread_id, "name": name, "source": source, "package": package}
    if source == SOURCE_NPM:
        body["npm_mode"] = npm_mode or NPM_MODE_GLOBAL
    elif npm_mode:
        body["npm_mode"] = npm_mode
    return with_gate_thread(body)


def commit_body(
    thread_id: str, preview_token: str, approval_id: str, decision: str, turn_id: str = ""
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "thread_id": thread_id,
        "preview_token": preview_token,
        "approval": {"approval_id": approval_id, "decision": decision},
    }
    return with_commit_claim(body, turn_id)


class CliInstallGateway:
    """两条安装路由的薄客户端；*post* 可注入假实现做单测。"""

    def __init__(self, base_url: str = "", post: PostJson | None = None, gateway: McpGateway | None = None) -> None:
        self._gateway = gateway or McpGateway(base_url, post)

    async def _send(self, route: str, body: dict[str, Any], timeout: float, *, commit: bool) -> CliInstallResult:
        try:
            data = await self._gateway._request(route, body, timeout)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("CLI install request failed route=%s: %s", route, type(error).__name__)
            partial = commit and request_may_have_started(error)
            message = _COMMIT_LOST_MESSAGE if partial else _UNAVAILABLE_MESSAGE
            return CliInstallResult(ok=False, code=LOCAL_CLI_INSTALL_FAILED, message=message, partial_install=partial)
        return parse_install_result(data)

    async def preview(
        self, thread_id: str, name: str, source: str, package: str, npm_mode: str | None
    ) -> CliInstallResult:
        body = preview_body(thread_id, name, source, package, npm_mode)
        return await self._send(ROUTE_CLI_INSTALL_PREVIEW, body, CLI_INSTALL_PREVIEW_TIMEOUT_SECONDS, commit=False)

    async def register_approval(self, approval_id: str, thread_id: str, preview_token: str) -> CliInstallResult:
        """弹卡前登记宿主票据；``ok=False`` 时不要弹卡。宿主不可达也按失败处理（fail closed）。"""
        body = registration_body(approval_id, thread_id, preview_token)
        try:
            data = await self._gateway._request(ROUTE_CLI_INSTALL_APPROVAL, body, CLI_INSTALL_APPROVAL_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("CLI install approval registration failed: %s", type(error).__name__)
            data = None
        ok, code, message, reason = parse_registration(data)
        if ok:
            return CliInstallResult(ok=True)
        if code:
            return CliInstallResult(ok=False, code=code, message=message, rejected=True, reason=reason)
        return CliInstallResult(ok=False, code=LOCAL_CLI_INSTALL_FAILED, message=message)

    async def commit(
        self,
        thread_id: str,
        preview_token: str,
        approval_id: str,
        decision: str,
        turn_id: str = "",
        timeout: float = CLI_INSTALL_COMMIT_TIMEOUT_SECONDS,
    ) -> CliInstallResult:
        body = commit_body(thread_id, preview_token, approval_id, decision, turn_id)
        return await self._send(ROUTE_CLI_INSTALL_COMMIT, body, timeout, commit=True)


_override: CliInstallGateway | None = None


def set_install_gateway_for_tests(gateway: CliInstallGateway | None) -> None:
    global _override
    _override = gateway


def install_gateway() -> CliInstallGateway:
    """共用进程内的网关客户端（同一宿主地址）。"""
    if _override is not None:
        return _override
    return CliInstallGateway(gateway=default_gateway())
