"""多模态 loop 原生图片块注入回归。

锁四件事：
- 截图 / 浏览器截图 / 生图 / view_image 的路径提取口径（只认成功结果、只认 screenshot action）；
- 注入按顺序、逐项结果：坏图 / 非图 / 超张数 / 超整批预算不会拖垮成功图片；
- ``build_tool_image_injection`` 只在 ``model_supports_vision`` 为真时产出 HumanMessage，
  且文字索引与图片块顺序一致；
- ``view_image`` 工具本身只做校验 + 文字清单，不产生图片块；prompt / compact 分支同源。
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from PIL import Image

from app.agent.context import compact
from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.file_rules import get_file_rules, get_read_rules
from app.agent.services import image_injection
from app.agent.services.image_injection import (
    build_injection_message,
    build_tool_image_injection,
    extract_injectable_image_paths,
    inject_images,
)
from app.agent.services.image_injection_replay import replay_tool_image_injections
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.tools.view_image_constants import AUTO_IMAGE_INJECTION_KEY, MAX_IMAGES_PER_INJECTION
from app.tools.view_image_tool import view_image

pytestmark = pytest.mark.usefixtures("image_roots_in_temp")  # Q161⑧：tmp 登记为合法图片根


def _write_png(path: Path, size: tuple[int, int] = (8, 8)) -> str:
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(buf, format="PNG")
    path.write_bytes(buf.getvalue())
    return str(path)


def _tool_result(name: str, output: str, *, tool_input: dict | None = None, success: bool = True) -> dict:
    return {
        "tool_call_id": "c1",
        "tool_name": name,
        "tool_input": tool_input or {},
        "output": output,
        "success": success,
        "duration_ms": 1,
    }


# ── 路径提取 ──


def test_extract_paths_from_multi_monitor_screenshot_output():
    output = "已截取 2/2 块显示器：\n显示器 0: a.png (10 bytes)\n路径: C:/shots/a.png\n显示器 1: b.png (10 bytes)\n路径: C:/shots/b.png"
    assert extract_injectable_image_paths(_tool_result("take_screenshot", output)) == [
        "C:/shots/a.png",
        "C:/shots/b.png",
    ]


def test_extract_paths_ignores_failed_results_and_non_screenshot_browser_actions():
    output = "浏览器截图已保存: browser.png (10 bytes)\n路径: C:/shots/browser.png"
    assert extract_injectable_image_paths(_tool_result("take_screenshot", output, success=False)) == []
    assert extract_injectable_image_paths(_tool_result("browser", output, tool_input={"action": "text"})) == []
    assert extract_injectable_image_paths(_tool_result("browser", output, tool_input={"action": "screenshot"})) == [
        "C:/shots/browser.png"
    ]
    # 不产图的工具永远为空，即使输出里恰好有"路径:"字样。
    assert extract_injectable_image_paths(_tool_result("read", "路径: C:/x.png")) == []


def test_extract_paths_for_view_image_come_from_arguments():
    result = _tool_result("view_image", "ok", tool_input={"paths": ["C:/a.png", "C:/b.jpg"]})
    assert extract_injectable_image_paths(result) == ["C:/a.png", "C:/b.jpg"]
    assert extract_injectable_image_paths(_tool_result("view_image", "ok", tool_input={"paths": "C:/one.png"})) == [
        "C:/one.png"
    ]


def test_extract_paths_from_creative_image_output():
    output = "生图完成，共 2 张。\n模型: m\n路径: C:/conv/t/out/creative-image-a-1.png\n路径: C:/conv/t/out/creative-image-a-2.png"
    assert extract_injectable_image_paths(_tool_result("creative_image", output)) == [
        "C:/conv/t/out/creative-image-a-1.png",
        "C:/conv/t/out/creative-image-a-2.png",
    ]
    assert extract_injectable_image_paths(_tool_result("creative_image", "Error: 生图失败: x", success=False)) == []


# ---------------------------------------------------------------------------
# 注入服务
# ---------------------------------------------------------------------------


def test_inject_images_keeps_order_and_reports_each_failure(tmp_path: Path):
    good = _write_png(tmp_path / "good.png")
    not_image = tmp_path / "notes.txt"
    not_image.write_text("hi", encoding="utf-8")
    missing = str(tmp_path / "missing.png")
    second = _write_png(tmp_path / "second.png")

    result = inject_images([good, str(not_image), missing, second, good])

    assert [(item.path, item.status) for item in result.items] == [
        (good, "injected"),
        (str(not_image), "not_an_image"),
        (missing, "not_a_file"),
        (second, "injected"),
    ]
    assert all(item.block["type"] == "image" for item in result.injected)
    assert all(item.block["source"]["type"] == "base64" for item in result.injected)


def test_inject_images_enforces_count_limit(tmp_path: Path):
    paths = [_write_png(tmp_path / f"s{i}.png") for i in range(MAX_IMAGES_PER_INJECTION + 2)]
    result = inject_images(paths)
    assert len(result.injected) == MAX_IMAGES_PER_INJECTION
    assert [item.status for item in result.items[MAX_IMAGES_PER_INJECTION:]] == ["count_limit", "count_limit"]


def test_inject_images_enforces_batch_budget(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    a = _write_png(tmp_path / "a.png")
    b = _write_png(tmp_path / "b.png")
    # 把整批预算压到只够一张（首张 data URL 长度 + 1），第二张必须被标记而不是静默丢掉。
    first_len = len(inject_images([a]).injected[0].block["source"]["data"]) + len("data:image/jpeg;base64,")
    monkeypatch.setattr(image_injection, "TOTAL_IMAGE_BUDGET", first_len + 1)
    result = inject_images([a, b])
    assert [item.status for item in result.items] == ["injected", "batch_budget_exhausted"]


def test_inject_images_over_single_budget_is_reported(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    a = _write_png(tmp_path / "a.png")
    monkeypatch.setattr(image_injection, "resolve_image_data_url", lambda *_args, **_kwargs: None)
    result = inject_images([a])
    assert [item.status for item in result.items] == ["over_budget"]
    assert "图片过大" in build_injection_message(result, source="截图").content[0]["text"]  # 0 张也有说明


def test_build_injection_message_orders_text_index_with_blocks(tmp_path: Path):
    a = _write_png(tmp_path / "a.png")
    b = _write_png(tmp_path / "b.png")
    missing = str(tmp_path / "gone.png")
    message = build_injection_message(inject_images([a, missing, b]), source="工具 take_screenshot 的结果")

    assert isinstance(message, HumanMessage)
    assert message.additional_kwargs[AUTO_IMAGE_INJECTION_KEY] is True
    text = message.content[0]["text"]
    assert f"1. {a}" in text and f"2. {b}" in text
    assert missing in text and "未能附上" in text
    assert [block["type"] for block in message.content[1:]] == ["image", "image"]


# ---------------------------------------------------------------------------
# tool_node 收口
# ---------------------------------------------------------------------------


def test_tool_image_injection_requires_multimodal_model(tmp_path: Path):
    shot = _write_png(tmp_path / "shot.png")
    results = [_tool_result("take_screenshot", f"截图已保存: shot.png (1 bytes)\n路径: {shot}")]

    assert build_tool_image_injection({"model_supports_vision": False, "model_config": {"agent": "m"}}, results) is None
    assert build_tool_image_injection({"model_config": {"agent": "m"}}, results) is None

    injected = build_tool_image_injection({"model_supports_vision": True, "model_config": {"agent": "m"}}, results)
    assert isinstance(injected, HumanMessage)
    assert injected.content[1]["type"] == "image"
    assert "take_screenshot" in injected.content[0]["text"]


def test_tool_image_injection_merges_multiple_tools_and_soft_skips_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    shot = _write_png(tmp_path / "shot.png")
    viewed = _write_png(tmp_path / "viewed.png")
    results = [
        _tool_result("take_screenshot", f"截图已保存: shot.png (1 bytes)\n路径: {shot}"),
        _tool_result("read", "nothing"),
        _tool_result("view_image", "ok", tool_input={"paths": [viewed]}),
    ]
    state = {"model_supports_vision": True, "model_config": {"agent": "m"}}
    injected = build_tool_image_injection(state, results)
    assert injected is not None
    assert [block["type"] for block in injected.content[1:]] == ["image", "image"]
    assert f"1. {shot}" in injected.content[0]["text"]
    assert f"2. {viewed}" in injected.content[0]["text"]

    def _boom(*_args, **_kwargs):
        raise RuntimeError("disk on fire")

    monkeypatch.setattr(image_injection, "inject_images", _boom)
    # 注入失败必须软跳过：返回 None，文本工具结果照常回到模型。
    assert build_tool_image_injection(state, results) is None


def test_tool_image_injection_ignores_tool_results_without_images():
    assert build_tool_image_injection({"model_supports_vision": True}, [_tool_result("read", "text")]) is None


# ---------------------------------------------------------------------------
# 历史重放
# ---------------------------------------------------------------------------


async def _view_image_turn(tmp_path: Path, paths: list[str]) -> list:
    output = await view_image.ainvoke({"paths": paths})
    return [
        AIMessage(
            content="",
            tool_calls=[
                {"id": "c1", "name": "view_image", "args": {"paths": paths}},
                {"id": "c2", "name": "read", "args": {"path": "a.txt"}},
            ],
        ),
        ToolMessage(content=output, tool_call_id="c1"),
        ToolMessage(content="text", tool_call_id="c2"),
        AIMessage(content="看到了"),
    ]


@pytest.mark.asyncio
async def test_replay_rebuilds_the_injection_after_the_tool_group(tmp_path: Path):
    shot = _write_png(tmp_path / "shot.png")
    history = await _view_image_turn(tmp_path, [shot])
    runtime = build_tool_image_injection(
        {"model_supports_vision": True, "model_config": {"agent": "m"}},
        [
            _tool_result("view_image", str(history[1].content), tool_input={"paths": [shot]}),
            _tool_result("read", "text"),
        ],
    )

    replayed = replay_tool_image_injections(history, supports_vision=True, model_key="m")

    assert [type(message).__name__ for message in replayed] == [
        "AIMessage",
        "ToolMessage",
        "ToolMessage",
        "HumanMessage",
        "AIMessage",
    ]
    assert replayed[3].content == runtime.content
    assert replay_tool_image_injections(history, supports_vision=False) == history


@pytest.mark.asyncio
async def test_replay_unwraps_deferred_calls(tmp_path: Path):
    shot = _write_png(tmp_path / "shot.png")
    history = await _view_image_turn(tmp_path, [shot])
    direct = replay_tool_image_injections(history, supports_vision=True, model_key="m")
    history[0] = AIMessage(
        content="",
        tool_calls=[
            {"id": "c1", "name": "call_deferred_tool", "args": {"name": "view_image", "arguments": {"paths": [shot]}}},
            {"id": "c2", "name": "read", "args": {"path": "a.txt"}},
        ],
    )

    replayed = replay_tool_image_injections(history, supports_vision=True, model_key="m")

    assert replayed[3].content == direct[3].content


@pytest.mark.asyncio
async def test_replay_skips_view_image_calls_that_attached_nothing(tmp_path: Path):
    history = await _view_image_turn(tmp_path, [str(tmp_path / "missing.png")])
    assert replay_tool_image_injections(history, supports_vision=True) == history


# ---------------------------------------------------------------------------
# view_image 工具
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_view_image_tool_validates_and_lists_paths(tmp_path: Path):
    good = _write_png(tmp_path / "good.png")
    text = tmp_path / "a.txt"
    text.write_text("x", encoding="utf-8")
    output = await view_image.ainvoke({"paths": [good, str(text), str(tmp_path / "missing.png")]})

    assert "1 张图片" in output
    assert f"1. {good}" in output
    assert "未通过校验" in output
    assert str(text) in output and "missing.png" in output
    # 工具本身不产图片块：注入由 tool_node 完成。
    assert isinstance(output, str)


@pytest.mark.asyncio
async def test_view_image_tool_rejects_empty_paths():
    assert (await view_image.ainvoke({"paths": []})).startswith("Error")


# ---------------------------------------------------------------------------
# prompt / compact 分支
# ---------------------------------------------------------------------------


def test_file_rules_branch_on_vision_capability():
    native = get_file_rules(supports_multimodal=True)
    assert "view_image" in native
    assert "analyze_image" not in native

    tool_based = get_file_rules(supports_multimodal=False)
    assert "analyze_image" in tool_based
    assert "view_image" not in tool_based

    native_read = get_read_rules(supports_multimodal=True)
    assert "view_image" in native_read and "analyze_image" not in native_read
    tool_read = get_read_rules()
    assert "analyze_image" in tool_read and "view_image" not in tool_read


def test_browser_rules_branch_on_vision_capability():
    native = get_browser_rules(supports_multimodal=True)
    assert "analyze_image" not in native
    assert "attached as images right after the tool result" in native and "do not end your turn" in native
    tool_based = get_browser_rules()
    assert "analyze_image" in tool_based
    # 其余规则不受分支影响。
    assert 'target="user"' in native and 'target="user"' in tool_based
    # 多标签用法挪进了 browser 的工具 description。
    from app.tools.browser_tool import browser

    assert "switch_tab(tab_id)" in browser.description


def test_compact_strips_native_image_and_legacy_image_url_blocks():
    native = HumanMessage(
        content=[
            {"type": "text", "text": "look"},
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}},
        ]
    )
    legacy = HumanMessage(
        content=[{"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}],
    )
    plain = AIMessage(content="ok")
    tool = ToolMessage(content="done", tool_call_id="c1")

    stripped = compact._strip_images_from_messages([native, legacy, plain, tool])

    assert stripped[0].content == [{"type": "text", "text": "look"}]
    assert stripped[1].content == [{"type": "text", "text": "[image content removed]"}]
    assert stripped[2] is plain
    assert stripped[3] is tool
