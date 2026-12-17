"""Flow 的 LLM 节点在 StablEdge Me 下的推理入口（第二段对齐稿 v0.1 B 类 D6）。

团队版前端直连 DAB `/api/v1/desktop/llm/chat/stream`；Me 没有 DAB，前端改调这里。sidecar 用同一份凭据租约经
`core.routing.chat_post` 发给本地核心，一次返回整段正文（不流式：Flow 节点只要最终文本，前端整段交给 onDelta）。
请求体与团队版流式接口同形（`model_key / messages / params`），前端两个形态只换地址。

记忆维护（Q-554）复用这条路由：可选 `purpose=memory_maintenance` 加宿主调用编号 `caller`，透传成
`extra.purpose` / `extra.caller` 记用量（caller 只用于计量，不做鉴权）；缓存按用途分开。不带时和原来一样。
这条路由只发一次、不换模型，失败直接回错。

记忆维护还必须带期望配置版本 `expected_config_revision`（Q-554b）：本地核心在发请求前比较，不一致回
`CONFIG_REVISION_MISMATCH`（不可重试，没发、没记用量行）。这个码只在组件给了类型化标记时才回，别处来的同名码
一律改成 `FLOW_LLM_FAILED`。装着的核心不支持这项检查（旧包）时回 `CORE_REVISION_CHECK_UNSUPPORTED`，不发。
记忆维护还必须带上游请求数上限 `max_upstream_attempts`（正整数，宿主从单模型视图读到的值），组件按它和自己算出的
上界取小；核心不认这个字段时回 `CORE_ATTEMPT_CAP_UNSUPPORTED`，不发。

以上记忆维护说的都是 Me。团队版的记忆维护按宿主编译形态分出去（参数规则见 :mod:`.flow_llm_contracts`），
由记忆会话的团队模块处理，不走这里的本地核心检查；请求体不能切换形态。
"""

from __future__ import annotations

from typing import Any, Final

from fastapi import APIRouter

from app.agent.context.cache_boundary import (
    CacheDecision,
    build_isolated_cache_decision,
    cache_decision_wire_fields,
)
from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.api.agent.flow_llm_contracts import ERR_FLOW_LLM_FAILED, FlowLlmRequest, FlowLlmResponse
from app.credentials import CredentialLeaseError, dab_context
from app.flavor import is_me_build
from app.llm.cloud_http import cloud_client
from app.llm.core import client as core_client
from app.llm.core.client import (
    BODY_PRECONDITION_FAILED,
    BODY_RESERVED_CODE,
    CODE_ATTEMPT_CAP_UNSUPPORTED,
    CODE_CONFIG_REVISION_MISMATCH,
    CODE_REVISION_CHECK_UNSUPPORTED,
    RESERVED_ERROR_CODES,
)
from app.llm.core.constants import (
    EXTRA_CALLER,
    EXTRA_EXPECTED_CONFIG_REVISION,
    EXTRA_MAX_UPSTREAM_ATTEMPTS,
    PURPOSE_MEMORY_MAINTENANCE,
)
from app.llm.core.routing import chat_post
from app.llm.core.runs import core_http_error
from app.primitives.messages import convert_to_messages

router = APIRouter()

#: 与 Flow 前端节点的上限同量级；节点自己的超时由前端 `signal` 管。
FLOW_LLM_TIMEOUT_SEC: Final = 600.0
FLOW_LLM_PATH: Final = "/flow-llm/generate"


def _message(data: Any) -> dict[str, Any]:
    choices = data.get("choices") if isinstance(data, dict) else None
    first = choices[0] if isinstance(choices, list) and choices else None
    message = first.get("message") if isinstance(first, dict) else None
    return message if isinstance(message, dict) else {}


def _cache_decision(req: FlowLlmRequest) -> CacheDecision:
    """旁路一次性调用的缓存决策（与标题、提交信息同一套）：系统消息并成 system，其余转成 LangChain 消息。"""
    system = "\n".join(str(m.get("content", "")) for m in req.messages if m.get("role") == "system")
    rest = convert_to_messages([m for m in req.messages if m.get("role") != "system"])
    return build_isolated_cache_decision(
        base_namespace=req.purpose,
        role=req.purpose,
        system_content=system,
        messages=rest,
        model_key=req.model_key,
        request_options=req.params,
    )


#: 本地核心客户端上的能力标志（`MhClient`）。
SUPPORTS_REVISION_CHECK: Final = "supports_revision_check"
SUPPORTS_ATTEMPT_CAP: Final = "supports_attempt_cap"


def _core_supports(is_local_core: bool, flag: str) -> bool:
    """只有本地核心、且装的组件声明了这项能力时才算支持（必须正好是 True）。"""
    if not is_local_core or not core_client.is_installed():
        return False
    try:
        return getattr(core_client.current(), flag, False) is True
    except core_client.CoreError:
        return False


def _unsupported(req: FlowLlmRequest, is_local_core: bool) -> ApiError | None:
    """记忆维护要的两项前置条件装着的核心做不到时，发之前就拒。"""
    if req.purpose != PURPOSE_MEMORY_MAINTENANCE:
        return None
    if not _core_supports(is_local_core, SUPPORTS_REVISION_CHECK):
        return err(
            "the model core cannot check the config revision", code=CODE_REVISION_CHECK_UNSUPPORTED, retryable=False
        )
    if not _core_supports(is_local_core, SUPPORTS_ATTEMPT_CAP):
        return err("the model core cannot cap upstream attempts", code=CODE_ATTEMPT_CAP_UNSUPPORTED, retryable=False)
    return None


def _failure(resp: Any) -> ApiError:
    """非 2xx → 错误信封。配置版本不符只认 sidecar 写的类型化标记；没有标记的保留码改成通用失败。"""
    info = core_http_error(resp).info
    try:
        body = resp.json()
    except ValueError:
        body = None
    body = body if isinstance(body, dict) else {}
    detail = info.detail or f"HTTP {resp.status_code}"
    if info.code == CODE_CONFIG_REVISION_MISMATCH and body.get(BODY_PRECONDITION_FAILED) is True:
        return err(detail, code=CODE_CONFIG_REVISION_MISMATCH, retryable=False)
    # 保留码没带标记，或者已经被改写过（`reserved_code`）：都是别处来的同名码，不能当成「没发」。
    if info.code in RESERVED_ERROR_CODES or body.get(BODY_RESERVED_CODE):
        return err(detail, code=ERR_FLOW_LLM_FAILED, retryable=False)
    return err(detail, code=info.code or ERR_FLOW_LLM_FAILED, retryable=info.retryable)


async def _team_memory_maintenance(req: FlowLlmRequest) -> ApiSuccess[FlowLlmResponse] | ApiError:
    """团队版记忆整理的分支。

    记忆会话的 `app.api.agent.memory_maintenance_dab.generate(req)` 合进来之前先明确回错（不发、不记用量）；
    接线时把这个函数体换成导入并调用那个模块，其他地方不动。
    """
    del req
    return err("memory maintenance is not available in this team build yet", code=ERR_FLOW_LLM_FAILED, retryable=False)


@router.post(FLOW_LLM_PATH, response_model=ApiEnvelope(FlowLlmResponse))
async def generate_flow_llm(req: FlowLlmRequest) -> ApiSuccess[FlowLlmResponse] | ApiError:
    # 形态只看宿主注入的编译形态；团队版记忆整理不走下面 Me 的本地核心检查。
    if req.purpose == PURPOSE_MEMORY_MAINTENANCE and not is_me_build():
        return await _team_memory_maintenance(req)
    try:
        dab = await dab_context()
    except CredentialLeaseError as exc:
        return err(f"model credentials are unavailable: {exc}", code=exc.code, retryable=exc.retryable)
    if (refusal := _unsupported(req, dab.lease.is_local_core)) is not None:
        return refusal
    try:
        decision = _cache_decision(req)
    except (TypeError, ValueError, NotImplementedError) as exc:
        return err(f"flow llm messages are invalid: {exc}", code=ERR_FLOW_LLM_FAILED, retryable=False)
    payload = {
        "model_key": req.model_key,
        "messages": req.messages,
        "params": req.params,
        **cache_decision_wire_fields(decision, purpose=req.purpose),
    }
    if req.caller is not None:
        payload["extra"][EXTRA_CALLER] = req.caller
    if req.expected_config_revision is not None:
        payload["extra"][EXTRA_EXPECTED_CONFIG_REVISION] = req.expected_config_revision
    if req.max_upstream_attempts is not None:
        payload["extra"][EXTRA_MAX_UPSTREAM_ATTEMPTS] = req.max_upstream_attempts
    try:
        async with cloud_client(timeout=FLOW_LLM_TIMEOUT_SEC) as client:
            resp = await chat_post(client, dab, payload)
    except Exception as exc:
        return err(f"flow llm call failed: {exc}", code=ERR_FLOW_LLM_FAILED, retryable=True)
    if not 200 <= resp.status_code < 300:
        return _failure(resp)
    data = resp.json()
    content = _message(data).get("content")
    stop_reason = data.get("stop_reason") if isinstance(data, dict) else None
    return ok(FlowLlmResponse(content=content if isinstance(content, str) else "", stop_reason=stop_reason))
