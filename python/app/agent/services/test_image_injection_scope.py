"""view_image 读根外图片 / 一张都没附上时，模型必须收到明确的文字说明（0.4.7 外部诊断）。

原缺陷：根外图片在 view_image 校验阶段放行（回「已请求查看」），注入阶段被路径守卫拒掉后
又被标成「超单图预算」，0 张成功时 ``build_injection_message`` 返回 None，模型什么都收不到，
反复调用 view_image 后结束回合空等。
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from PIL import Image

from app.agent.services.image_injection import build_tool_image_injection, inject_images, tool_image_injection
from app.agent.services.image_injection_constants import (
    IMAGE_INJECTION_META_KEY,
    STATUS_NOT_A_FILE,
    STATUS_OUTSIDE_SCOPE,
)
from app.agent.services.image_injection_replay import replay_tool_image_injections
from app.config import config
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.tools.view_image_constants import VIEW_IMAGE_ACCEPTED_PREFIX, VIEW_IMAGE_OUTSIDE_SCOPE_HINT
from app.tools.view_image_tool import view_image

VISION_STATE = {"model_supports_vision": True, "model_config": {"agent": "m"}}


def _write_png(path: Path) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (30, 200, 30)).save(buf, format="PNG")
    path.write_bytes(buf.getvalue())
    return str(path)


@pytest.fixture
def scoped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[str, str]:
    """只把 tmp/root 登记为合法根；返回（根内图片，根外图片）。"""
    root = tmp_path / "root"
    root.mkdir()
    monkeypatch.setattr(config, "conversations_dir", str(root))
    monkeypatch.setattr(config, "workspace_root", "")
    monkeypatch.setattr(config, "user_root", "")
    return _write_png(root / "inside.png"), _write_png(tmp_path / "outside" / "preview.png")


def _view_result(paths: list[str], output: str) -> dict:
    return {
        "tool_call_id": "c1",
        "tool_name": "view_image",
        "tool_input": {"paths": paths},
        "output": output,
        "success": True,
    }


@pytest.mark.asyncio
async def test_view_image_rejects_paths_outside_scope(scoped: tuple[str, str]):
    inside, outside = scoped
    only_outside = await view_image.ainvoke({"paths": [outside]})
    assert not only_outside.startswith(VIEW_IMAGE_ACCEPTED_PREFIX)
    assert f"{outside}：{VIEW_IMAGE_OUTSIDE_SCOPE_HINT}" in only_outside

    mixed = await view_image.ainvoke({"paths": [inside, outside]})
    assert mixed.startswith(f"{VIEW_IMAGE_ACCEPTED_PREFIX}1 张")
    assert "不要结束回合" in mixed and VIEW_IMAGE_OUTSIDE_SCOPE_HINT in mixed


def test_inject_images_labels_outside_scope_not_over_budget(scoped: tuple[str, str], tmp_path: Path):
    inside, outside = scoped
    result = inject_images([inside, outside, str(tmp_path / "root" / "gone.png")])
    assert [item.status for item in result.items] == ["injected", STATUS_OUTSIDE_SCOPE, STATUS_NOT_A_FILE]


@pytest.mark.asyncio
async def test_zero_injected_still_sends_text_and_replays_it(scoped: tuple[str, str]):
    _, outside = scoped
    output = await view_image.ainvoke({"paths": [outside]})
    outcome = tool_image_injection(VISION_STATE, [_view_result([outside], output)])

    assert outcome is not None and isinstance(outcome.message, HumanMessage)
    assert outcome.paths == []
    text = outcome.message.content[0]["text"]
    assert len(outcome.message.content) == 1  # 没有图片块，只有说明
    assert "一张都没有附上" in text and f"- {outside}：{VIEW_IMAGE_OUTSIDE_SCOPE_HINT}" in text
    assert outcome.meta()["text"] == text

    history = [
        AIMessage(content="", tool_calls=[{"id": "c1", "name": "view_image", "args": {"paths": [outside]}}]),
        ToolMessage(content=output, tool_call_id="c1", additional_kwargs={IMAGE_INJECTION_META_KEY: outcome.meta()}),
        AIMessage(content="复制到工作区再看"),
    ]
    replayed = replay_tool_image_injections(history, supports_vision=True, model_key="m")
    assert [type(m).__name__ for m in replayed] == ["AIMessage", "ToolMessage", "HumanMessage", "AIMessage"]
    assert replayed[2].content == outcome.message.content


def test_empty_decision_still_replays_nothing(scoped: tuple[str, str]):
    _, outside = scoped
    meta = {"text": "", "paths": []}  # 非多模态时落库的「没附图」
    history = [
        AIMessage(content="", tool_calls=[{"id": "c1", "name": "view_image", "args": {"paths": [outside]}}]),
        ToolMessage(content="x", tool_call_id="c1", additional_kwargs={IMAGE_INJECTION_META_KEY: meta}),
    ]
    assert replay_tool_image_injections(history, supports_vision=True) == history
    assert build_tool_image_injection({"model_supports_vision": False}, [_view_result([outside], "x")]) is None
