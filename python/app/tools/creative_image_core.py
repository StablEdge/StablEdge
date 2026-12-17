"""creative_image 在 StablEdge Me 里的传输层：调 sidecar 进程内的 MH 组件，不连 DAB。

``creative_image_http._dab_request`` 在本地核心租约下把请求交给 :func:`core_request`：团队版 DAB 生图代理
的路径在这里一一对到组件的入口（与 MH 12-11 对齐），工具入口、轮询和落盘逻辑不用分两套。

- 参考图 ``POST /files``：组件没有上传入口，读好的字节在这里编成 data URL 当作 ``storage_url`` 交回，
  随提交放进 ``image_urls``；大小和图片头由组件再校验一次，存成它自己的参考文件。
- 能力 ``GET /capabilities``、``/capabilities/{name}``、``GET /models``：走组件的 ``config_request``（与配置页同一条路），
  回包外层与 DAB 透传的相同；组件里 ``model_id`` 就是 ``/models`` 的 ``model``，也是提交用的 ``body.model``，
  ``pricing`` 恒为 null。
- 提交 ``POST /generations`` / ``/edits``：组件按 ``image_urls`` 是否为空自己分生成和编辑。团队版才有的
  ``conversation_uuid`` 不传（组件不收未定义字段）；会话 id 放在 ``CallContext.caller``，幂等键放在
  ``CallContext.idempotency_key``（同一个键直接拿回已建的任务）。
- 任务 ``GET /tasks/{id}``、取消 ``POST /tasks/{id}/cancel``：回包形状与 DAB 相同（status、error_code、
  error_message、result.images[].url）。
- 结果图 ``/v1/files/{id}/content``：:func:`read_core_file` 从组件的 data_dir 读出来，由调用方复制进会话
  目录；原件归组件按保留期清理，这里不移动、不删除。

组件抛的 :class:`~app.llm.core.client.CoreError` 换成工具的错误：503 且可重试（组件未就绪、队列满）
按暂时不可用处理，轮询时退避；其余一律不可重试，错误码留在说明里交给模型。
"""

from __future__ import annotations

import asyncio
import base64
import re
from collections.abc import Mapping
from typing import Any, Final
from urllib.parse import quote, unquote, urlsplit

from app.llm.core.client import CallContext, CoreError, MeCoreClient, call_async
from app.llm.core.mh_boot import config_reply
from app.runtime.context import current_thread_id
from app.tools.creative_image_constants import (
    ALLOWED_MIME_TYPES,
    EXTENSIONS,
    HTTP_SERVICE_UNAVAILABLE,
    MAX_RESULT_BYTES_ME,
)
from app.tools.creative_image_modes import CreativeImageError, CreativeImageRetryableError

#: 用量记录里的用途（原来的 ``X-Usage-Purpose``）。
IMAGE_PURPOSE: Final = "image"
#: 团队版 DAB 才认的字段，组件的 body 里不带。
_TEAM_ONLY_FIELDS: Final = frozenset({"conversation_uuid"})
_FILES_ROUTE: Final = "/files"
_SUBMIT_ROUTES: Final = frozenset({"/generations", "/edits"})
_TASK_ROUTE: Final = re.compile(r"^/tasks/([^/]+)$")
_CANCEL_ROUTE: Final = re.compile(r"^/tasks/([^/]+)/cancel$")
_CAPABILITIES_ROUTE: Final = "/capabilities"
_CAPABILITY_DETAIL_ROUTE: Final = re.compile(r"^/capabilities/([^/]+)$")
_MODELS_ROUTE: Final = "/models"
#: 组件进程内的能力路由（MH 12-11）。
_CORE_CAPABILITIES: Final = "/v1/image/capability"
_CORE_CAPABILITY_DETAIL: Final = "/v1/image/capability/detail/{model}"
_CORE_MODELS: Final = "/v1/image/models"
_HTTP_ERROR_MIN: Final = 400
#: 组件结果图的地址形状（MH 12-11）：``/v1/files/{file_id}/content``。
_RESULT_URL: Final = re.compile(r"^/v1/files/([A-Za-z0-9_-]{1,128})/content$")

#: 组件落盘的结果图按后缀认格式；不用 mimetypes，Windows 上它未必认得 .webp。
_SUFFIX_MIME: Final = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}

UNSUPPORTED_ROUTE_MESSAGE: Final = "本机模型核心不支持这个生图请求"
RESULT_FILE_MISSING_MESSAGE: Final = "生图结果文件已不在本机模型核心的目录里"


def _tool_error(exc: CoreError) -> CreativeImageError:
    if exc.retryable is True and exc.status == HTTP_SERVICE_UNAVAILABLE:
        return CreativeImageRetryableError(str(exc))
    return CreativeImageError(str(exc))


def _data_url(content: bytes | None, content_type: str | None) -> str:
    mime = (content_type or "").lower()
    if not content or mime not in ALLOWED_MIME_TYPES:
        raise CreativeImageError("参考图内容为空或格式不受支持")
    return f"data:{mime};base64,{base64.b64encode(content).decode('ascii')}"


def _config_error(status: int, body: Any) -> CoreError:
    detail = body if isinstance(body, dict) else {}
    code = str(detail.get("error_code") or detail.get("code") or f"HTTP {status}")
    message = str(detail.get("message") or "")
    return CoreError(code, message, status=status, retryable=detail.get("retryable") is True)


async def _config_get(path: str) -> dict[str, Any]:
    response = await call_async(lambda client: client.config_request("GET", path))
    reply = config_reply(response)
    status, body = reply["status"], reply["body"]
    if status >= _HTTP_ERROR_MIN:
        raise _config_error(status, body)
    if not isinstance(body, dict):
        raise CreativeImageError("本机模型核心返回了无效的生图能力响应")
    return body


def _submit_body(payload: Mapping[str, object] | None) -> dict[str, object]:
    return {key: value for key, value in (payload or {}).items() if key not in _TEAM_ONLY_FIELDS}


async def _dispatch(
    method: str,
    route: str,
    *,
    json: Mapping[str, object] | None,
    content: bytes | None,
    content_type: str | None,
    idempotency_key: str | None,
) -> dict[str, Any]:
    if method == "GET" and route == _CAPABILITIES_ROUTE:
        return await _config_get(_CORE_CAPABILITIES)
    if method == "GET" and route == _MODELS_ROUTE:
        return await _config_get(_CORE_MODELS)
    detail = _CAPABILITY_DETAIL_ROUTE.match(route)
    if method == "GET" and detail:
        model = quote(unquote(detail.group(1)), safe="")
        return await _config_get(_CORE_CAPABILITY_DETAIL.format(model=model))
    if method == "POST" and route == _FILES_ROUTE:
        return {"storage_url": _data_url(content, content_type)}
    if method == "POST" and route in _SUBMIT_ROUTES:
        body = _submit_body(json)
        ctx = CallContext(
            caller=current_thread_id.get() or "",
            purpose=IMAGE_PURPOSE,
            idempotency_key=idempotency_key or "",
        )
        return await call_async(lambda client: client.image_submit(body, ctx=ctx))
    task = _TASK_ROUTE.match(route)
    if method == "GET" and task:
        task_id = unquote(task.group(1))
        return await call_async(lambda client: client.image_task(task_id))
    cancel = _CANCEL_ROUTE.match(route)
    if method == "POST" and cancel:
        task_id = unquote(cancel.group(1))
        return await call_async(lambda client: client.image_cancel(task_id))
    raise CreativeImageError(f"{UNSUPPORTED_ROUTE_MESSAGE}: {method} {route}")


async def core_request(
    method: str,
    path: str,
    *,
    json: Mapping[str, object] | None = None,
    content: bytes | None = None,
    content_type: str | None = None,
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """按 DAB ``/images`` 的方法和路径调组件；回包形状与 DAB 相同。"""
    try:
        return await _dispatch(
            method,
            urlsplit(path).path,
            json=json,
            content=content,
            content_type=content_type,
            idempotency_key=idempotency_key,
        )
    except CoreError as exc:
        raise _tool_error(exc) from exc


async def _media_path(client: MeCoreClient, file_id: str) -> Any:
    return client.media_file(file_id)


def _read_limited(path: Any) -> bytes:
    try:
        if path.stat().st_size > MAX_RESULT_BYTES_ME:
            raise CreativeImageError(f"生图结果超过 {MAX_RESULT_BYTES_ME // (1024 * 1024)} MiB")
        return bytes(path.read_bytes())
    except FileNotFoundError as exc:
        raise CreativeImageError(RESULT_FILE_MISSING_MESSAGE) from exc


async def read_core_file(url: str) -> tuple[bytes, str] | None:
    """组件结果图（``/v1/files/{id}/content``）的内容和扩展名；不是这种地址时返回 ``None``。"""
    matched = _RESULT_URL.match(url)
    if matched is None:
        return None
    file_id = matched.group(1)
    try:
        path = await call_async(lambda client: _media_path(client, file_id))
    except CoreError as exc:
        raise _tool_error(exc) from exc
    suffix = str(getattr(path, "suffix", "")).lower()
    mime = _SUFFIX_MIME.get(suffix)
    if mime is None:
        raise CreativeImageError(f"生图结果格式不受支持: {suffix or 'unknown'}")
    data = await asyncio.to_thread(_read_limited, path)
    return data, EXTENSIONS[mime]


__all__ = ["IMAGE_PURPOSE", "core_request", "read_core_file"]
