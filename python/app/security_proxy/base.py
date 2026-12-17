from __future__ import annotations

import logging
from http import HTTPStatus
from typing import TYPE_CHECKING, Any

from app.skills.constants import (
    SKILL_INSTALL_APPROVAL_ROUTE,
    SKILL_INSTALL_APPROVAL_TIMEOUT_SECONDS,
    SKILL_INSTALL_COMMIT_MANY_ROUTE,
    SKILL_INSTALL_COMMIT_MANY_TIMEOUT_SECONDS,
    SKILL_INSTALL_COMMIT_ROUTE,
    SKILL_INSTALL_COMMIT_TIMEOUT_SECONDS,
    SKILL_INSTALL_PREVIEW_ROUTE,
    SKILL_INSTALL_PREVIEW_TIMEOUT_SECONDS,
    SKILL_INSTALL_RESCAN_ROUTE,
    SKILL_INSTALL_RESCAN_TIMEOUT_SECONDS,
)
from app.tools.artifact_constants import ARTIFACT_RECORD_ROUTE, ARTIFACT_RECORD_TIMEOUT_SECONDS
from app.tools.conversation_constants import RECALL_GATEWAY_TIMEOUT_SECONDS
from app.tools.public_errors import is_expected_rejection, public_tool_error

from .compat import loopback_client
from .constants import CACHE_BOUNDARY_COMMIT_TIMEOUT_SECONDS, CACHE_BOUNDARY_READ_TIMEOUT_SECONDS
from .errors import _raise_with_body
from .routes import (
    _ROUTE_CACHE_BOUNDARY_COMMIT,
    _ROUTE_CACHE_BOUNDARY_READ,
    _ROUTE_CONTEXT_CYCLE_COMMIT,
    _ROUTE_CONTEXT_CYCLE_READ,
    _ROUTE_PEER_CREATE,
    _ROUTE_PEER_CREATE_TARGET,
    _ROUTE_PEER_REPLY,
    _ROUTE_PEER_SEND,
    _ROUTE_PROJECT_INSTRUCTIONS_READ,
    _ROUTE_RECALL_CONVERSATION_GET,
    _ROUTE_RECALL_CONVERSATION_SEARCH,
    _ROUTE_RECALL_CONVERSATION_STATUS,
    _ROUTE_SUBAGENT_STATE,
)

if TYPE_CHECKING:
    from app.skills.install_service import (
        SkillInstallBatchResult,
        SkillInstallCommitManyRequest,
        SkillInstallCommitRequest,
        SkillInstallCommitResult,
        SkillInstallPreviewRequest,
        SkillInstallPreviewResult,
    )
    from app.tools.artifact_contracts import ArtifactRecord, ArtifactRecordRequest

logger = logging.getLogger(__name__)


def gateway_failure_log_level(status: int, body: str) -> int:
    """网关失败的日志级别：4xx 且带不可重试业务码（预期内拒绝）记 WARNING，其余仍记 ERROR。

    不单凭状态码降级：宿主把 ``MEMORY_STORAGE_UNAVAILABLE`` 等存储故障也包成 400 Validation 返回。
    """
    is_client_error = HTTPStatus.BAD_REQUEST <= status < HTTPStatus.INTERNAL_SERVER_ERROR
    return logging.WARNING if is_client_error and is_expected_rejection(body) else logging.ERROR


class BaseMixin:
    base_url: str

    def __init__(self, base_url: str):
        self.base_url = base_url.rstrip("/")

    async def _post_json(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        # 网关 token 由共享 loopback client 作为默认头统一携带（`client.gateway_headers`），
        # 这里不再按路由白名单决定带不带：网关侧已是全路由校验。
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}{route}", json=payload, timeout=timeout)
            if resp.is_error and (route.startswith("/secure/rule-proposal/") or route.startswith("/secure/memory/")):
                logger.log(
                    gateway_failure_log_level(resp.status_code, resp.text),
                    "security gateway request failed route=%s status=%s body=%s",
                    route,
                    resp.status_code,
                    resp.text,
                )
                domain = "rule_proposal" if "rule-proposal" in route else "memory"
                raise RuntimeError(public_tool_error(domain, RuntimeError(resp.text)))
            _raise_with_body(resp)
            return resp.json()

    async def conversation_search(self, payload: dict[str, Any]) -> dict[str, Any]:
        data = await self._post_json(_ROUTE_RECALL_CONVERSATION_SEARCH, payload, RECALL_GATEWAY_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def conversation_get(self, payload: dict[str, Any]) -> dict[str, Any]:
        data = await self._post_json(_ROUTE_RECALL_CONVERSATION_GET, payload, RECALL_GATEWAY_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def conversation_status(self, payload: dict[str, Any]) -> dict[str, Any]:
        """批量取对话的宿主事实（可见性、错误条报告、中断记录、最近活动、忙碌的常驻终端）。"""
        data = await self._post_json(_ROUTE_RECALL_CONVERSATION_STATUS, payload, RECALL_GATEWAY_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def peer_send(self, payload: dict[str, Any]) -> dict[str, Any]:
        """发跨对话消息；业务拒绝以 `{ok: false, error}` 返回，不抛异常。"""
        data = await self._post_json(_ROUTE_PEER_SEND, payload, 15.0)
        return dict(data) if isinstance(data, dict) else {}

    async def peer_reply(self, payload: dict[str, Any]) -> dict[str, Any]:
        data = await self._post_json(_ROUTE_PEER_REPLY, payload, 15.0)
        return dict(data) if isinstance(data, dict) else {}

    async def peer_create(self, payload: dict[str, Any]) -> dict[str, Any]:
        """新建对话并投递首信；业务拒绝以 `{ok: false, error}` 返回，不抛异常。"""
        data = await self._post_json(_ROUTE_PEER_CREATE, payload, 15.0)
        return dict(data) if isinstance(data, dict) else {}

    async def peer_create_target(self, payload: dict[str, Any]) -> dict[str, Any]:
        """只解析 `create` 的目标项目（不写库）；找不到 / 重名以 `{ok: false, error}` 返回。"""
        data = await self._post_json(_ROUTE_PEER_CREATE_TARGET, payload, 15.0)
        return dict(data) if isinstance(data, dict) else {}

    async def read_project_instructions(self, request: str | dict[str, Any]) -> dict[str, Any]:
        """系统级读取 thread 工作区规则；该能力不注册为 Agent Tool。"""
        payload = {"thread_id": request} if isinstance(request, str) else request
        data = await self._post_json(_ROUTE_PROJECT_INSTRUCTIONS_READ, payload, 15.0)
        return dict(data) if isinstance(data, dict) else {}

    async def commit_cache_boundary(
        self,
        *,
        thread_id: str,
        expected_epoch: int,
        final_epoch: int,
        snapshot: dict[str, Any],
        catch_up: bool = False,
    ) -> dict[str, Any]:
        """Persist the authoritative main-thread cache state before an LLM call.

        ``catch_up``: Host 落后于已发给 DAB 的 epoch 时按 max(已存, final_epoch) 前移，仍拒绝往回写。
        """
        payload: dict[str, Any] = {
            "thread_id": thread_id,
            "expected_epoch": expected_epoch,
            "final_epoch": final_epoch,
            "snapshot": snapshot,
        }
        if catch_up:
            payload["catch_up"] = True
        data = await self._post_json(
            _ROUTE_CACHE_BOUNDARY_COMMIT,
            payload,
            CACHE_BOUNDARY_COMMIT_TIMEOUT_SECONDS,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def read_cache_boundary(self, thread_id: str) -> dict[str, Any]:
        """Read Host-authoritative cache state before request preflight."""
        data = await self._post_json(
            _ROUTE_CACHE_BOUNDARY_READ, {"thread_id": thread_id}, CACHE_BOUNDARY_READ_TIMEOUT_SECONDS
        )
        return dict(data) if isinstance(data, dict) else {}

    async def read_context_cycle(self, thread_id: str) -> dict[str, Any] | None:
        """读取对话当前上下文周期；还没有周期时返回 None。"""
        data = await self._post_json(_ROUTE_CONTEXT_CYCLE_READ, {"thread_id": thread_id}, 15.0)
        cycle = data.get("cycle") if isinstance(data, dict) else None
        return dict(cycle) if isinstance(cycle, dict) else None

    async def commit_context_cycle(
        self, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]
    ) -> dict[str, Any]:
        """以 `expected_cycle_id` 为 CAS 期望值写入新周期；库里周期已变时 Host 返回 409。"""
        data = await self._post_json(
            _ROUTE_CONTEXT_CYCLE_COMMIT,
            {"thread_id": thread_id, "expected_cycle_id": expected_cycle_id, "cycle": cycle},
            15.0,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def subagent_state(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Load or atomically mutate a reusable subagent checkpoint."""
        data = await self._post_json(_ROUTE_SUBAGENT_STATE, payload, 30.0)
        return dict(data) if isinstance(data, dict) else {}

    async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord:
        from app.tools.artifact_contracts import ArtifactRecord

        data = await self._post_json(
            ARTIFACT_RECORD_ROUTE, request.model_dump(mode="json"), ARTIFACT_RECORD_TIMEOUT_SECONDS
        )
        return ArtifactRecord.model_validate(data)

    async def skill_install_preview(self, request: SkillInstallPreviewRequest) -> SkillInstallPreviewResult:
        from app.skills.install_service import SkillInstallPreviewResult

        data = await self._post_json(
            SKILL_INSTALL_PREVIEW_ROUTE,
            request.model_dump(mode="json"),
            SKILL_INSTALL_PREVIEW_TIMEOUT_SECONDS,
        )
        return SkillInstallPreviewResult.model_validate(data)

    async def skill_install_commit(self, request: SkillInstallCommitRequest) -> SkillInstallCommitResult:
        from app.skills.install_service import SkillInstallCommitResult

        data = await self._post_json(
            SKILL_INSTALL_COMMIT_ROUTE,
            request.model_dump(mode="json"),
            SKILL_INSTALL_COMMIT_TIMEOUT_SECONDS,
        )
        return SkillInstallCommitResult.model_validate(data)

    async def skill_install_commit_many(self, request: SkillInstallCommitManyRequest) -> SkillInstallBatchResult:
        """批量提交；网关契约为 camelCase（与 Tauri DTO 同一结构体）。"""
        from app.skills.install_service import SkillInstallBatchResult

        data = await self._post_json(
            SKILL_INSTALL_COMMIT_MANY_ROUTE,
            request.model_dump(mode="json", by_alias=True),
            SKILL_INSTALL_COMMIT_MANY_TIMEOUT_SECONDS,
        )
        return SkillInstallBatchResult.model_validate(data)

    async def skill_install_approval(self, payload: dict[str, Any]) -> dict[str, Any]:
        """登记 Skill 安装审批票据（snake_case）；宿主拒绝时抛 ``httpx.HTTPStatusError``。"""
        data = await self._post_json(SKILL_INSTALL_APPROVAL_ROUTE, payload, SKILL_INSTALL_APPROVAL_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def skill_install_rescan(self) -> int:
        data = await self._post_json(SKILL_INSTALL_RESCAN_ROUTE, {}, SKILL_INSTALL_RESCAN_TIMEOUT_SECONDS)
        if not isinstance(data, int) or data < 0:
            raise ValueError("Host skill rescan returned an invalid count")
        return data

    async def get_access_scope(self, thread_id: str | None = None) -> dict[str, Any]:
        """查询访问范围；带 thread_id 时按该对话绑定的 workspace 解析（D6）。"""
        params = {"thread_id": thread_id} if thread_id else {}
        async with loopback_client() as client:
            resp = await client.get(f"{self.base_url}/secure/config/scope", params=params, timeout=5.0)
            _raise_with_body(resp)
            return resp.json()

    async def health_check(self) -> bool:
        try:
            async with loopback_client() as client:
                resp = await client.post(f"{self.base_url}/health", timeout=5.0)
                return resp.status_code == 200
        except Exception:
            return False
