"""creative_image 的 Me 传输层：DAB 生图路径对到进程内 MH 组件的入口。"""

from __future__ import annotations

import asyncio
import base64
import threading
from collections.abc import Iterator, Mapping
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.llm.core import client as core_client
from app.llm.core.client import CallContext, CoreError
from app.runtime.context import current_thread_id
from app.tools import creative_image_core as module
from app.tools.creative_image_constants import MAX_RESULT_BYTES_ME
from app.tools.creative_image_modes import CreativeImageError, CreativeImageRetryableError

PNG = b"\x89PNG\r\n\x1a\nfake"


class FakeCore:
    def __init__(self, files: dict[str, Path] | None = None) -> None:
        self.calls: list[tuple[str, Any, Any]] = []
        self.files = files or {}
        self.error: CoreError | None = None

    def _record(self, name: str, arg: Any, ctx: Any = None) -> None:
        self.calls.append((name, arg, ctx))
        if self.error is not None:
            raise self.error

    async def image_submit(self, body: Mapping[str, Any], *, ctx: CallContext) -> dict[str, Any]:
        self._record("submit", dict(body), ctx)
        return {"task_id": "t-1", "status": "queued", "deduped": False}

    async def image_task(self, task_id: str) -> dict[str, Any]:
        self._record("task", task_id)
        return {"task_id": task_id, "status": "running"}

    async def image_cancel(self, task_id: str) -> dict[str, Any]:
        self._record("cancel", task_id)
        return {"task_id": task_id, "status": "canceled", "cancel_requested": True}

    def media_file(self, file_id: str) -> Path:
        self._record("media", file_id)
        return self.files[file_id]

    async def config_request(self, method: str, path: str, **kwargs: Any) -> Any:
        self._record("config", (method, path))
        if path.endswith("/missing"):
            return SimpleNamespace(status=404, body={"error_code": "MODEL_NOT_FOUND", "message": "no"})
        return SimpleNamespace(status=200, body={"models": [], "path": path})


@pytest.fixture
def installed() -> Iterator[list[FakeCore]]:
    holder: list[FakeCore] = []
    yield holder
    core_client.clear()


async def _install(holder: list[FakeCore], fake: FakeCore) -> FakeCore:
    core_client.install(fake, asyncio.get_running_loop())  # type: ignore[arg-type]
    holder.append(fake)
    return fake


@pytest.mark.asyncio
async def test_submit_drops_team_fields_and_carries_idempotency(installed: list[FakeCore]) -> None:
    fake = await _install(installed, FakeCore())
    token = current_thread_id.set("thread-1")
    try:
        body = await module.core_request(
            "POST",
            "/edits",
            json={"model": "m", "image_urls": ["data:x"], "conversation_uuid": "c" * 32},
            idempotency_key="desktop-image-abc",
        )
    finally:
        current_thread_id.reset(token)
    assert body["task_id"] == "t-1"
    name, sent, ctx = fake.calls[0]
    assert name == "submit"
    assert sent == {"model": "m", "image_urls": ["data:x"]}
    assert (ctx.idempotency_key, ctx.request_id, ctx.caller, ctx.purpose) == (
        "desktop-image-abc",
        "",
        "thread-1",
        module.IMAGE_PURPOSE,
    )


@pytest.mark.asyncio
async def test_task_and_cancel_routes(installed: list[FakeCore]) -> None:
    fake = await _install(installed, FakeCore())
    assert (await module.core_request("GET", "/tasks/t%2F1"))["status"] == "running"
    assert (await module.core_request("POST", "/tasks/t-1/cancel"))["status"] == "canceled"
    assert [(name, arg) for name, arg, _ in fake.calls] == [("task", "t/1"), ("cancel", "t-1")]


@pytest.mark.asyncio
async def test_reference_upload_becomes_data_url(installed: list[FakeCore]) -> None:
    fake = await _install(installed, FakeCore())
    body = await module.core_request("POST", "/files?filename=a.png", content=PNG, content_type="image/png")
    assert body["storage_url"] == "data:image/png;base64," + base64.b64encode(PNG).decode()
    assert fake.calls == []
    with pytest.raises(CreativeImageError):
        await module.core_request("POST", "/files?filename=a.txt", content=b"x", content_type="text/plain")


@pytest.mark.asyncio
async def test_capability_routes_go_through_config_request(installed: list[FakeCore]) -> None:
    fake = await _install(installed, FakeCore())
    assert (await module.core_request("GET", "/capabilities"))["path"] == "/v1/image/capability"
    assert (await module.core_request("GET", "/models"))["path"] == "/v1/image/models"
    detail = await module.core_request("GET", "/capabilities/seed%20dream%2F4")
    assert detail["path"] == "/v1/image/capability/detail/seed%20dream%2F4"
    with pytest.raises(CreativeImageError, match="MODEL_NOT_FOUND") as excinfo:
        await module.core_request("GET", "/capabilities/missing")
    assert not isinstance(excinfo.value, CreativeImageRetryableError)
    with pytest.raises(CreativeImageError, match=module.UNSUPPORTED_ROUTE_MESSAGE):
        await module.core_request("DELETE", "/models")
    assert [arg for name, arg, _ in fake.calls] == [
        ("GET", "/v1/image/capability"),
        ("GET", "/v1/image/models"),
        ("GET", "/v1/image/capability/detail/seed%20dream%2F4"),
        ("GET", "/v1/image/capability/detail/missing"),
    ]


class CatalogCore(FakeCore):
    """组件的能力形状（MH 12-11）：model_id 就是可调用的 model，没配 display_name 时为 null。"""

    async def config_request(self, method: str, path: str, **kwargs: Any) -> Any:
        summary = {"mode_values": ["text_to_image", "image_to_image"]}
        entry = {"model_id": "seedream", "provider_model": "doubao-seedream-4-0", "capability_summary": summary}
        bodies = {
            "/v1/image/capability": {"models": [entry]},
            "/v1/image/capability/detail/seedream": entry,
            "/v1/image/models": {"models": [{"model": "seedream", "display_name": None}], "providers": []},
        }
        return SimpleNamespace(status=200, body=bodies[path])


@pytest.mark.asyncio
async def test_resolve_model_matches_component_model_id(installed: list[FakeCore]) -> None:
    from app.credentials.lease import ME_LOCAL_AUTH_CONTEXT
    from app.credentials.testing import installed_lease
    from app.tools import creative_image

    await _install(installed, CatalogCore())
    with installed_lease(agent_backend_url="", auth_context_id=ME_LOCAL_AUTH_CONTEXT):
        slug, display_name, detail = await creative_image._resolve_model("SeeDream")
    assert (slug, display_name) == ("seedream", "seedream")
    assert detail["capability_summary"]["mode_values"] == ["text_to_image", "image_to_image"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "retryable"),
    [
        (CoreError("IMAGE_QUEUE_FULL", "busy", status=503, retryable=True), True),
        (CoreError("MODEL_NOT_FOUND", "no such model", status=400, retryable=False), False),
        (CoreError("ORIGIN_NOT_TRUSTED", "denied", status=403, retryable=False), False),
    ],
)
async def test_component_errors_become_tool_errors(
    installed: list[FakeCore], error: CoreError, retryable: bool
) -> None:
    fake = await _install(installed, FakeCore())
    fake.error = error
    with pytest.raises(CreativeImageError) as excinfo:
        await module.core_request("POST", "/generations", json={"model": "m"})
    assert isinstance(excinfo.value, CreativeImageRetryableError) is retryable
    assert error.code in str(excinfo.value)


@pytest.mark.asyncio
async def test_not_ready_is_retryable() -> None:
    core_client.clear()
    with pytest.raises(CreativeImageRetryableError, match=core_client.CODE_NOT_READY):
        await module.core_request("GET", "/tasks/t-1")


@pytest.mark.asyncio
async def test_read_core_file(installed: list[FakeCore], tmp_path: Path) -> None:
    image = tmp_path / "out.png"
    image.write_bytes(PNG)
    fake = await _install(installed, FakeCore({"f_1": image, "gone": tmp_path / "gone.png"}))
    assert await module.read_core_file("https://cdn.example/a.png") is None
    assert await module.read_core_file("/v1/files/f_1/content") == (PNG, "png")
    assert image.exists()  # 原件归组件，不移走
    with pytest.raises(CreativeImageError, match=module.RESULT_FILE_MISSING_MESSAGE):
        await module.read_core_file("/v1/files/gone/content")
    assert [arg for _, arg, _ in fake.calls] == ["f_1", "gone"]


@pytest.mark.asyncio
async def test_read_core_file_size_limit(installed: list[FakeCore], tmp_path: Path) -> None:
    image = tmp_path / "big.webp"
    with image.open("wb") as handle:
        handle.truncate(MAX_RESULT_BYTES_ME + 1)
    await _install(installed, FakeCore({"big": image}))
    with pytest.raises(CreativeImageError, match="MiB"):
        await module.read_core_file("/v1/files/big/content")


@pytest.mark.asyncio
async def test_call_async_hops_to_component_loop() -> None:
    """工具跑在别的事件循环里时，组件调用投递回组件自己的循环。"""
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    seen: list[asyncio.AbstractEventLoop] = []

    class LoopProbe(FakeCore):
        async def image_task(self, task_id: str) -> dict[str, Any]:
            seen.append(asyncio.get_running_loop())
            return {"task_id": task_id, "status": "queued"}

    try:
        core_client.install(LoopProbe(), loop)  # type: ignore[arg-type]
        assert (await module.core_request("GET", "/tasks/t-1"))["status"] == "queued"
        assert seen == [loop]
    finally:
        core_client.clear()
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=5)
        loop.close()
