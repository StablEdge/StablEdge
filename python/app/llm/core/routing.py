"""按租约选推理通道：`me-local` 租约走本地核心（sidecar 进程里的 MH 组件），其余照旧走 DAB。

Me 形态下 sidecar 不向宿主申请租约，`CredentialProvider` 直接给出本机租约（`credentials.lease.local_core_lease`），
所以「是不是本地核心」仍按租约判断，调用点不用另外看形态。

- `pick`：`BackendProxyChatModel` 的四个入口按租约换成 `core.runs` 的同名函数（同签名）。
- `chat_post`：旁路一次性调用（标题、提交信息、需求整理、分享摘要、看图）原来直接 `POST {api_base}/llm/chat`
  再读 `choices[0].message`；本地核心时改调组件的 `messages`，结果转回 DAB 形状包成 `httpx.Response`，调用点不改。
- `local_catalog`：模型清单（`app.llm.model_catalog`）在本地核心时读组件的 `public_models`（翻形状见 `core.catalog`）。
- `is_credential_stale`：首帧前「换一代租约重试一次」的判定，只剩 DAB 的 JWT 到期（本机没有调用令牌了）。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, TypeVar

import httpx

from app.credentials import DabRequestContext
from app.credentials.lease import CredentialLease
from app.llm.proxy import stream as dab_runs
from app.llm.proxy.errors import is_desktop_credential_stale

from . import client as core_client
from . import runs as core_runs
from .cache_wire_guard import require_cache_decision_wire_fields
from .catalog import ITEMS_FIELD, catalog_payload
from .client import CoreError
from .request import call_context, messages_body
from .response import generate_data

_F = TypeVar("_F", bound=Callable[..., Any])

_CORE_RUNNERS: dict[Callable[..., Any], Callable[..., Any]] = {
    dab_runs.run_generate: core_runs.run_generate,
    dab_runs.run_generate_async: core_runs.run_generate_async,
    dab_runs.run_stream: core_runs.run_stream,
    dab_runs.run_stream_async: core_runs.run_stream_async,
}
_DAB_CHAT_PATH = "/llm/chat"
_DAB_CATALOG_PATH = "/models"
_HTTP_OK = 200


def pick(lease: CredentialLease, runner: _F) -> _F:
    """本地核心租约时换成核心入口；不认识的入口（如测试替身）原样返回。"""
    if not lease.is_local_core:
        return runner
    return _CORE_RUNNERS.get(runner, runner)  # type: ignore[return-value]


def is_credential_stale(exc: BaseException | None) -> bool:
    return is_desktop_credential_stale(exc)


async def chat_post(
    client: httpx.AsyncClient, dab: DabRequestContext, payload: dict[str, Any], *, timeout: Any = None
) -> httpx.Response:
    """一次非流式推理。DAB 路径与原调用完全相同；核心路径的 2xx 响应体已转成 DAB 形状。

    这是旁路直连 DAB `/llm/chat` 的唯一出口：请求体必须带 `cache_decision_wire_fields` 的协调器字段，缺了直接拒发。
    本地核心不认这些字段（`messages_body` 会丢掉），不校验。组件在进程内，`client` 与 `timeout` 不用。
    """
    if not dab.lease.is_local_core:
        require_cache_decision_wire_fields(payload)
        return await client.post(f"{dab.api_base}{_DAB_CHAT_PATH}", json=payload, headers=dab.headers)
    body = messages_body(payload, stream=False)
    try:
        reply = await core_client.current().messages(body, ctx=call_context(payload))
    except CoreError as exc:
        return core_runs.error_response(exc)
    request = httpx.Request("POST", core_runs.CORE_MESSAGES_TARGET)
    return httpx.Response(_HTTP_OK, json=generate_data(reply), request=request)


def catalog_request(dab: DabRequestContext) -> tuple[str, dict[str, str]]:
    """DAB 清单请求的 URL 与请求头（本地核心走 :func:`local_catalog`）。"""
    return f"{dab.api_base}{_DAB_CATALOG_PATH}", dab.headers


def local_catalog() -> dict[str, Any]:
    """本地核心的模型清单，翻成 DAB `/models` 形状；组件没就绪时抛 `CoreError`。"""
    return catalog_payload({ITEMS_FIELD: core_client.current().public_models()})
