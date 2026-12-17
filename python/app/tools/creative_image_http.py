"""creative_image 的 DAB 传输层：请求、参考图上传、任务轮询与结果下载。

从 ``creative_image.py`` 拆出；工具入口仍从那里按模块属性调用这些函数（测试也在那里打桩）。
"""

from __future__ import annotations

import asyncio
import mimetypes
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from app.config import config
from app.credentials import credential_provider, dab_context
from app.credentials.password_change_required import (
    PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE,
    is_password_change_required_http_response,
)
from app.credentials.password_changed import PASSWORD_CHANGED_TOOL_MESSAGE
from app.flavor import is_me_build
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.creative_image_constants import (
    ALLOWED_MIME_TYPES,
    COMPANY_BALANCE_INSUFFICIENT,
    COMPANY_BALANCE_INSUFFICIENT_MESSAGE,
    ERROR_CODE_FIELD,
    EXTENSIONS,
    HTTP_FORBIDDEN,
    HTTP_PAYMENT_REQUIRED,
    HTTP_SERVICE_UNAVAILABLE,
    IMAGE_TIMEOUT_ERROR,
    MAX_REFERENCE_BYTES,
    MAX_REFERENCE_IMAGES,
    MAX_REFERENCE_TOTAL_BYTES,
    MAX_REFERENCE_TOTAL_BYTES_ME,
    MAX_RESULT_BYTES,
    PERSONAL_BALANCE_INSUFFICIENT,
    PERSONAL_BALANCE_INSUFFICIENT_MESSAGE,
    POLL_DELAY_STEP_SECONDS,
    POLL_INITIAL_DELAY_SECONDS,
    POLL_MAX_DELAY_SECONDS,
    POLL_REQUEST_TIMEOUT_SECONDS,
    POLL_TIMEOUT_SECONDS,
    POLL_TIMEOUT_SECONDS_ME,
    PROVIDER_TIMEOUT,
    REAL_NAME_REQUIRED,
    REAL_NAME_REQUIRED_MESSAGE,
    RETRYABLE_FIELD,
    TERMINAL_STATUSES,
)
from app.tools.creative_image_core import core_request, read_core_file
from app.tools.creative_image_modes import CreativeImageError, CreativeImageRetryableError


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _error_message(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return f"HTTP {response.status_code}"
    if isinstance(body, dict):
        detail = body.get("detail", body)
        if isinstance(detail, dict):
            return str(detail.get("message") or detail.get("code") or detail)
        return str(detail)
    return f"HTTP {response.status_code}"


def _error_sources(response: httpx.Response) -> tuple[dict[str, Any], ...]:
    """响应体的根和 ``detail``（是对象时）；不是 JSON 对象时为空。"""
    try:
        body = response.json()
    except ValueError:
        return ()
    if not isinstance(body, dict):
        return ()
    detail = body.get("detail")
    return (body, detail) if isinstance(detail, dict) else (body,)


def _is_retryable_unavailable(response: httpx.Response) -> bool:
    """503 且响应体（根或 ``detail``）显式声明 ``retryable: true``；其余一律不算可重试。"""
    if response.status_code != HTTP_SERVICE_UNAVAILABLE:
        return False
    return any(source.get(RETRYABLE_FIELD) is True for source in _error_sources(response))


#: DAB 生图预检的拒绝（状态码, 业务码, 交给模型和桌面的说明）：都不可重试，要用户先处理。
_ADMISSION_REFUSALS: tuple[tuple[int, str, str], ...] = (
    (HTTP_PAYMENT_REQUIRED, PERSONAL_BALANCE_INSUFFICIENT, PERSONAL_BALANCE_INSUFFICIENT_MESSAGE),
    (HTTP_PAYMENT_REQUIRED, COMPANY_BALANCE_INSUFFICIENT, COMPANY_BALANCE_INSUFFICIENT_MESSAGE),
    (HTTP_FORBIDDEN, REAL_NAME_REQUIRED, REAL_NAME_REQUIRED_MESSAGE),
)


def _personal_admission_refusal(response: httpx.Response) -> str | None:
    """命中预检拒绝（个人 / 公司余额不足 402、未实名 403）时返回对应说明，否则 ``None``。"""
    codes = [source.get(ERROR_CODE_FIELD) for source in _error_sources(response)]
    for status_code, code, message in _ADMISSION_REFUSALS:
        if response.status_code == status_code and code in codes:
            return message
    return None


async def _dab_request(
    method: str,
    path: str,
    *,
    json: dict[str, object] | None = None,
    content: bytes | None = None,
    content_type: str | None = None,
    idempotency_key: str | None = None,
    timeout: float = 60,
) -> dict[str, Any]:
    context = await dab_context()
    if context.lease.is_local_core:
        # Me：走 sidecar 进程内的 MH 组件，路径对照见 creative_image_core。
        return await core_request(
            method,
            path,
            json=json,
            content=content,
            content_type=content_type,
            idempotency_key=idempotency_key,
        )
    headers = dict(context.headers)
    if content_type:
        headers["Content-Type"] = content_type
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
        response = await client.request(
            method,
            f"{context.api_base}/images{path}",
            json=json,
            content=content,
            headers=headers,
        )
    if response.status_code >= 400:
        if credential_provider().mark_if_password_changed(response, context.lease.auth_context_id):
            raise CreativeImageError(PASSWORD_CHANGED_TOOL_MESSAGE)
        if is_password_change_required_http_response(response):
            raise CreativeImageError(PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE)
        refusal = _personal_admission_refusal(response)
        if refusal is not None:
            raise CreativeImageError(refusal)
        if _is_retryable_unavailable(response):
            raise CreativeImageRetryableError(_error_message(response))
        raise CreativeImageError(_error_message(response))
    try:
        body = response.json()
    except ValueError as exc:
        raise CreativeImageError("DAB 返回了无效的生图响应") from exc
    if not isinstance(body, dict):
        raise CreativeImageError("DAB 返回了无效的生图响应")
    return body


async def _read_reference(path: str) -> tuple[str, bytes, str]:
    classified = await _proxy().path_classify(path, thread_id=current_thread_id.get())
    if classified.get("decision") != "allow":
        raise CreativeImageError(f"参考图路径不在当前会话允许范围内: {path}")
    resolved = str(classified.get("resolved_path") or path)
    mime = (mimetypes.guess_type(resolved)[0] or "").lower()
    if mime not in ALLOWED_MIME_TYPES:
        raise CreativeImageError(f"不支持的参考图格式: {path}")
    target = Path(resolved)
    try:
        size = target.stat().st_size
        if size < 1 or size > MAX_REFERENCE_BYTES:
            raise CreativeImageError(f"参考图必须在 1 byte 到 20 MiB 之间: {path}")
        data = target.read_bytes()
    except CreativeImageError:
        raise
    except OSError as exc:
        raise CreativeImageError(f"无法读取参考图: {path}") from exc
    return target.name, data, mime


async def _upload_references(paths: list[str]) -> list[str]:
    if len(paths) > MAX_REFERENCE_IMAGES:
        raise CreativeImageError(f"参考图最多 {MAX_REFERENCE_IMAGES} 张")
    urls: list[str] = []
    total = 0
    limit = MAX_REFERENCE_TOTAL_BYTES_ME if is_me_build() else MAX_REFERENCE_TOTAL_BYTES
    for path in paths:
        filename, data, mime = await _read_reference(path)
        total += len(data)
        if total > limit:
            raise CreativeImageError(f"参考图总大小不能超过 {limit // (1024 * 1024)} MiB")
        body = await _dab_request(
            "POST",
            f"/files?filename={quote(filename, safe='')}",
            content=data,
            content_type=mime,
        )
        storage_url = str(body.get("storage_url") or "")
        if not storage_url:
            raise CreativeImageError("DAB 未返回参考图存储地址")
        urls.append(storage_url)
    return urls


async def _poll_task(task_id: str) -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + (POLL_TIMEOUT_SECONDS_ME if is_me_build() else POLL_TIMEOUT_SECONDS)
    delay = POLL_INITIAL_DELAY_SECONDS
    while True:
        try:
            task = await _dab_request("GET", f"/tasks/{quote(task_id, safe='')}", timeout=POLL_REQUEST_TIMEOUT_SECONDS)
        except CreativeImageRetryableError:
            task = {}  # 暂时不可用：按未完成处理，继续退避，仍受总超时约束
        status = str(task.get("status") or "")
        if status in TERMINAL_STATUSES:
            return task
        if loop.time() >= deadline:
            try:
                await _dab_request("POST", f"/tasks/{quote(task_id, safe='')}/cancel")
            except Exception:
                pass
            # 与网关 PROVIDER_TIMEOUT 共用同一份文案与「不要自动重试」提示；上面的 cancel 照发。
            raise CreativeImageError(IMAGE_TIMEOUT_ERROR)
        await asyncio.sleep(delay)
        delay = min(POLL_MAX_DELAY_SECONDS, delay + POLL_DELAY_STEP_SECONDS)


def _task_failure_message(task: dict[str, Any]) -> str:
    """终态不是 succeeded 的任务对应的失败文案；由工具入口包成 CreativeImageError 抛出。"""
    if task.get("error_code") == PROVIDER_TIMEOUT:
        # 不加「生图任务失败:」前缀，外层已统一包装为「Error: 生图失败: ...」，避免文案叠加。
        return IMAGE_TIMEOUT_ERROR
    status = str(task.get("status") or "")
    message = str(task.get("error_message") or task.get("error_code") or status)
    return f"生图任务失败: {message}"


async def _download_target(url: str) -> tuple[str, dict[str, str]]:
    """外部结果只认 https（不带令牌）。"""
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise CreativeImageError("生图结果不是可信的 HTTPS 地址")
    return url, {}


async def _download_image(url: str) -> tuple[bytes, str]:
    local = await read_core_file(url)
    if local is not None:
        return local
    url, headers = await _download_target(url)
    async with httpx.AsyncClient(
        timeout=60,
        # 带令牌时不跟随重定向，防止令牌被带到别的地址。
        follow_redirects=not headers,
        trust_env=False,
    ) as client:
        async with client.stream("GET", url, headers=headers) as response:
            if response.status_code >= 400:
                raise CreativeImageError(f"下载生图结果失败: HTTP {response.status_code}")
            mime = response.headers.get("content-type", "").split(";", 1)[0].lower()
            if mime not in ALLOWED_MIME_TYPES:
                raise CreativeImageError(f"生图结果格式不受支持: {mime or 'unknown'}")
            content_length = int(response.headers.get("content-length") or 0)
            if content_length > MAX_RESULT_BYTES:
                raise CreativeImageError("生图结果超过 20 MiB")
            chunks: list[bytes] = []
            size = 0
            async for chunk in response.aiter_bytes():
                size += len(chunk)
                if size > MAX_RESULT_BYTES:
                    raise CreativeImageError("生图结果超过 20 MiB")
                chunks.append(chunk)
    return b"".join(chunks), EXTENSIONS[mime]
