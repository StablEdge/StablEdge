from __future__ import annotations

import pytest

from app.flavor import FLAVOR_ENV, FLAVOR_ME
from app.runtime.context import current_thread_id, current_tool_call_id
from app.tools import creative_image as module
from app.tools.creative_image_constants import MAX_IMAGE_COUNT_ME
from app.tools.creative_image_testing import capabilities as _capabilities
from app.tools.creative_image_testing import catalog as _catalog
from app.tools.creative_image_testing import detail as _detail


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("references", "count", "submit_path", "expected_mode", "saved"),
    [
        ([], 1, "/generations", "text_to_image", ["thread/out/one.png"]),
        ([], 3, "/generations", "text_to_images", ["thread/out/1.png", "thread/out/2.png"]),
        (["reference.png"], 1, "/edits", "image_to_image", ["thread/out/edit.png"]),
        (
            ["one.png", "two.png"],
            3,
            "/edits",
            "images_to_images",
            ["thread/out/1.png", "thread/out/2.png"],
        ),
    ],
)
async def test_creative_image_supports_single_multi_and_edit(
    monkeypatch: pytest.MonkeyPatch,
    references: list[str],
    count: int,
    submit_path: str,
    expected_mode: str,
    saved: list[str],
) -> None:
    calls: list[tuple[str, str, dict[str, object]]] = []

    async def fake_request(method: str, path: str, **kwargs: object) -> dict[str, object]:
        calls.append((method, path, kwargs))
        if path == "/capabilities":
            return _capabilities()
        if path == "/capabilities/Seedream%205.0%20Lite":
            return _detail()
        if path == "/models":
            return _catalog()
        if path in {"/generations", "/edits"}:
            return {"task_id": "task-1", "status": "queued"}
        raise AssertionError(path)

    async def fake_upload(paths: list[str]) -> list[str]:
        return [f"https://oss.example/{index}.png" for index, _path in enumerate(paths)] if paths else []

    async def fake_poll(task_id: str) -> dict[str, object]:
        assert task_id == "task-1"
        return {
            "task_id": task_id,
            "status": "succeeded",
            "result": {"images": [{"url": "https://oss.example/result.png"}]},
        }

    async def fake_save(task_id: str, urls: list[str]) -> list[str]:
        assert task_id == "task-1"
        assert urls == ["https://oss.example/result.png"]
        return saved

    monkeypatch.setattr(module, "_dab_request", fake_request)
    monkeypatch.setattr(module, "_upload_references", fake_upload)
    monkeypatch.setattr(module, "_poll_task", fake_poll)
    monkeypatch.setattr(module, "_save_results", fake_save)

    thread_token = current_thread_id.set("a" * 32)
    tool_token = current_tool_call_id.set("tool-call-1")
    try:
        result = await module.creative_image.coroutine(
            prompt="draw an island",
            action_name="生成海岛图片",
            model="Seedream 5.0 Lite",
            count=count,
            reference_paths=references,
        )
    finally:
        current_tool_call_id.reset(tool_token)
        current_thread_id.reset(thread_token)

    submit = next(call for call in calls if call[1] == submit_path)
    payload = submit[2]["json"]
    assert isinstance(payload, dict)
    assert payload["n"] == count
    assert payload["mode"] == expected_mode
    if expected_mode.endswith("_to_images"):
        assert f"生成一组共 {count} 张" in str(payload["prompt"])
    assert payload["conversation_uuid"] == "a" * 32
    assert bool(payload["image_urls"]) is bool(references)
    assert str(submit[2]["idempotency_key"]).startswith("desktop-image-")
    assert result.startswith(f"生图完成，共 {len(saved)} 张")
    assert all(f"路径: {path}" in result for path in saved)


def test_mode_normalization_aligns_count_and_references() -> None:
    allowed = module._mode_values(_detail())
    assert module._normalize_mode("auto", allowed=allowed, image_ref_count=0, requested_n=3) == "text_to_images"
    assert (
        module._normalize_mode("text_to_image", allowed=allowed, image_ref_count=2, requested_n=3) == "images_to_images"
    )
    assert module._align_n_with_mode("image_to_image", 3) == 1
    assert module._align_n_with_mode("text_to_images", 1) == 2


def test_transparent_background_selects_png_and_rejects_jpeg() -> None:
    assert module._resolve_output_options(
        _detail(),
        background="transparent",
        output_format="auto",
    ) == ("transparent", "png")

    with pytest.raises(module.CreativeImageError, match="png 或 webp"):
        module._resolve_output_options(
            _detail(),
            background="transparent",
            output_format="jpeg",
        )


@pytest.mark.asyncio
async def test_creative_image_validates_count_before_network(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def unexpected(*_args: object, **_kwargs: object) -> dict[str, object]:
        raise AssertionError("network must not be called")

    monkeypatch.setattr(module, "_dab_request", unexpected)
    result = await module.creative_image.coroutine(
        prompt="draw",
        action_name="生成图片",
        model="Seedream 5.0 Lite",
        count=16,
    )
    assert result == "Error: count 必须在 1 到 15 之间。"


@pytest.mark.asyncio
async def test_creative_image_me_build_caps_count_at_ten(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def unexpected(*_args: object, **_kwargs: object) -> dict[str, object]:
        raise AssertionError("network must not be called")

    monkeypatch.setattr(module, "_dab_request", unexpected)
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)
    result = await module.creative_image.coroutine(
        prompt="draw",
        action_name="生成图片",
        model="Seedream 5.0 Lite",
        count=MAX_IMAGE_COUNT_ME + 1,
    )
    assert result == f"Error: count 必须在 1 到 {MAX_IMAGE_COUNT_ME} 之间。"


@pytest.mark.asyncio
async def test_capability_tools_hide_provider_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_request(method: str, path: str, **_kwargs: object) -> dict[str, object]:
        assert method == "GET"
        if path == "/capabilities":
            return _capabilities()
        if path == "/capabilities/Seedream%205.0%20Lite":
            return _detail()
        raise AssertionError(path)

    monkeypatch.setattr(module, "_dab_request", fake_request)
    listed = await module.list_image_model_capabilities.coroutine()
    detailed = await module.get_image_model_capability_detail.coroutine(model="Seedream 5.0 Lite")

    assert "Seedream 5.0 Lite" in listed
    assert "provider_model" not in listed
    assert "多图输出要求" in detailed
    assert "provider_model" not in detailed
