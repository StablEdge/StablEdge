"""creative_image 传输层在 StablEdge Me 里的分支：总时限用组件那份、生图交给进程内 MH 组件。"""

from __future__ import annotations

import pytest

from app.credentials.lease import ME_LOCAL_AUTH_CONTEXT
from app.credentials.testing import installed_lease
from app.tools import creative_image_http as module
from app.tools.creative_image_constants import IMAGE_TIMEOUT_ERROR
from app.tools.creative_image_modes import CreativeImageError
from app.tools.test_creative_image_http import SUCCEEDED, _route, _scripted


@pytest.mark.asyncio
async def test_me_poll_uses_component_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    """Me 用组件的总时限，团队版那份改了也不影响。"""
    calls: list[tuple[str, str]] = []

    async def no_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr(module.asyncio, "sleep", no_sleep)
    monkeypatch.setattr(module, "is_me_build", lambda: True)
    monkeypatch.setattr(module, "POLL_TIMEOUT_SECONDS", 10_000)
    monkeypatch.setattr(module, "POLL_TIMEOUT_SECONDS_ME", 0)
    monkeypatch.setattr(module, "_dab_request", _scripted([{"status": "running"}], calls))

    with pytest.raises(CreativeImageError, match=IMAGE_TIMEOUT_ERROR):
        await module._poll_task("task-1")
    assert calls[-1] == ("POST", "/tasks/task-1/cancel")


@pytest.mark.asyncio
async def test_local_core_image_goes_to_component_without_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Me：生图交给进程内的 MH 组件（creative_image_core），不发任何网络请求。"""
    seen = _route(monkeypatch, 200, SUCCEEDED)
    calls: list[tuple[str, str, dict[str, object]]] = []

    async def fake_core(method: str, path: str, **kwargs: object) -> dict[str, object]:
        calls.append((method, path, kwargs))
        return {"task_id": "t-1", "status": "queued"}

    monkeypatch.setattr(module, "core_request", fake_core)
    with installed_lease(agent_backend_url="", auth_context_id=ME_LOCAL_AUTH_CONTEXT):
        body = await module._dab_request("POST", "/generations", json={"model": "m"}, idempotency_key="k")
    assert body == {"task_id": "t-1", "status": "queued"}
    assert calls == [
        (
            "POST",
            "/generations",
            {"json": {"model": "m"}, "content": None, "content_type": None, "idempotency_key": "k"},
        )
    ]
    assert seen == []
