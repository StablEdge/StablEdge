"""MCP 图片：经安全网关落盘 → 按路径注入 → 下一轮从缓存逐字节回放；以及各种回落。

宿主用假网关（``McpGateway(post=...)``）替身；``file_write_bytes`` 用假代理替身，把字节写进临时
``conversations_dir``，与宿主 ``/secure/file/write`` 写到对话目录的效果一致。
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from PIL import Image

from app.agent.constants import CUSTOM_EVENT_TOOL_RESULT_REMINDER
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services import image_injection_mcp, mcp_adapter
from app.agent.services.image_injection import extract_injectable_image_paths
from app.agent.services.image_injection_constants import IMAGE_INJECTION_META_KEY, META_PATHS_KEY
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.stream_chunks import tool_result_reminder_fields
from app.api.agent.stream_event_policy import PLUGIN_TOOL_EVENT_NAMES
from app.config import config
from app.llm.proxy.serialization import _messages_to_dicts
from app.mcp.constants import ROUTE_MCP_CALL
from app.mcp.gateway import McpCallResult, McpGateway
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage
from app.runtime.context import current_thread_id
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.deferred_tools import make_deferred_meta_tools
from app.tools.view_image_constants import AUTO_IMAGE_INJECTION_KEY

THREAD = "t-mcp"
CALL_ID = "c-mcp"
MCP_NAME = "mcp__fs__shot"
USER_TEXT = "截个图"
NEXT_USER_TEXT = "好"


def _png_b64() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (10, 120, 200)).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def _image(mime: str = "image/png") -> dict[str, Any]:
    return {"type": "image", "mime": mime, "data_base64": _png_b64()}


class _FakeProxy:
    """替身 ``RustSecurityProxy``：记录写入请求，按需失败。"""

    def __init__(self, *, fail: bool = False, response: Any = None) -> None:
        self.fail, self.response = fail, response
        self.writes: list[tuple[str, str | None]] = []

    async def file_write_bytes(self, path: str, data: bytes, thread_id: str | None = None) -> Any:
        self.writes.append((path, thread_id))
        if self.fail:
            raise RuntimeError("host refused")
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_bytes(data)
        return self.response


@pytest.fixture
def scoped(tmp_path: Path) -> Iterator[Path]:
    saved = (config.user_root, config.cache_dir, config.conversations_dir)
    config.user_root = config.cache_dir = str(tmp_path / "root")
    config.conversations_dir = str(tmp_path / "conv")
    token = current_thread_id.set(THREAD)
    try:
        yield tmp_path
    finally:
        current_thread_id.reset(token)
        config.user_root, config.cache_dir, config.conversations_dir = saved


def _use_proxy(proxy: _FakeProxy):  # noqa: ANN202
    return patch.object(image_injection_mcp, "_proxy", lambda: proxy)


async def _attach(result: McpCallResult, *, vision: bool = True, thread_id: str = THREAD, call_id: str = CALL_ID):
    meta = {"model_supports_vision": vision}
    return await image_injection_mcp.attach_mcp_images(result, call_id=call_id, thread_id=thread_id, metadata=meta)


# ---- attach_mcp_images：先校验后落盘、回落 -------------------------------------------------


@pytest.mark.asyncio
async def test_attach_writes_through_the_gateway_into_the_thread_in_dir(scoped: Path) -> None:
    proxy = _FakeProxy()
    with _use_proxy(proxy):
        attached = await _attach(McpCallResult(status="ok", content=[{"type": "text", "text": "x"}, _image()]))
    expected = scoped / "conv" / THREAD / "in" / f"mcp-{CALL_ID}-1.png"
    assert attached == {1: str(expected)}
    assert proxy.writes == [(str(expected), THREAD)]
    assert expected.read_bytes() == base64.b64decode(_png_b64())


@pytest.mark.asyncio
async def test_malicious_mime_server_and_call_id_do_not_reach_the_path(scoped: Path) -> None:
    proxy = _FakeProxy()
    blocks = [_image("image/png/../../evil"), _image("image/jpeg"), {**_image(), "name": "../../x.exe"}]
    with _use_proxy(proxy):
        attached = await _attach(McpCallResult(status="ok", content=blocks), call_id="../..\\evil:id")
    in_dir = scoped / "conv" / THREAD / "in"
    assert attached == {1: str(in_dir / "mcp-evilid-1.jpg"), 2: str(in_dir / "mcp-evilid-2.png")}
    assert all(Path(path).parent == in_dir for path, _ in proxy.writes)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("vision", "thread_id", "status"),
    [(False, THREAD, "ok"), (True, "", "ok"), (True, THREAD, "error")],
)
async def test_non_vision_missing_thread_or_error_never_writes(
    scoped: Path, vision: bool, thread_id: str, status: str
) -> None:
    proxy = _FakeProxy()
    with _use_proxy(proxy):
        attached = await _attach(McpCallResult(status=status, content=[_image()]), vision=vision, thread_id=thread_id)
    assert attached == {} and proxy.writes == []


@pytest.mark.asyncio
async def test_rejected_images_are_not_written(scoped: Path) -> None:
    proxy = _FakeProxy()
    blocks = [_image("image/svg+xml"), {"type": "image", "mime": "image/png", "data_base64": "@@@@"}]
    with _use_proxy(proxy):
        assert await _attach(McpCallResult(status="ok", content=blocks)) == {}
    assert proxy.writes == []


@pytest.mark.asyncio
async def test_scope_not_pushed_falls_back_without_writing(scoped: Path) -> None:
    config.conversations_dir = ""
    proxy = _FakeProxy()
    with _use_proxy(proxy):
        assert await _attach(McpCallResult(status="ok", content=[_image()])) == {}
    assert proxy.writes == []


@pytest.mark.asyncio
@pytest.mark.parametrize("proxy", [_FakeProxy(fail=True), _FakeProxy(response={"stored_path": ""})])
async def test_write_failure_falls_back_to_placeholder(scoped: Path, proxy: _FakeProxy) -> None:
    with _use_proxy(proxy):
        assert await _attach(McpCallResult(status="ok", content=[_image()])) == {}


# ---- tool_node 全链路：轮内附图 + 回放逐字节一致 -------------------------------------------


async def _run_turn(response: dict[str, Any], proxy: _FakeProxy, *, vision: bool = True, name: str = MCP_NAME):
    custom: list[dict] = []

    async def record(name, data, **_kwargs):  # noqa: ARG001, ANN001
        custom.append({"name": name, "data": data})

    async def post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        assert route == ROUTE_MCP_CALL
        return response

    async def swallow(*_args: Any, **_kwargs: Any) -> None:
        return None

    call = {"id": CALL_ID, "name": CALL_DEFERRED_TOOL_NAME, "args": {"name": name, "arguments": {}}}
    state = {
        "messages": [AIMessage(content="", tool_calls=[call])],
        "tool_results": [],
        "chat_mode": "agent",
        "model_supports_vision": vision,
        "model_config": {"agent": "m"},
    }
    mcp_adapter.set_gateway_for_tests(McpGateway(post=post))
    try:
        with (
            _use_proxy(proxy),
            patch.object(mcp_adapter, "emit_custom_event", swallow),
            patch.object(tool_node_module, "dispatch", record),
            patch.object(definition_reminder, "dispatch", record),
        ):
            node = make_tool_node(make_deferred_meta_tools([]))
            update = await node(state, {"metadata": {"thread_id": THREAD}})  # type: ignore[arg-type]
    finally:
        mcp_adapter.set_gateway_for_tests(None)
    runtime: list[BaseMessage] = [HumanMessage(content=USER_TEXT), AIMessage(content="", tool_calls=[call])]
    runtime += update["messages"]
    frames = [
        tool_result_reminder_fields(item["data"], PLUGIN_TOOL_EVENT_NAMES)
        for item in custom
        if item["name"] == CUSTOM_EVENT_TOOL_RESULT_REMINDER
    ]
    return call, runtime, frames


def _history(call: dict, runtime: list[BaseMessage], frames: list[dict]) -> list[HistoryItem]:
    meta = next((frame[IMAGE_INJECTION_META_KEY] for frame in frames if IMAGE_INJECTION_META_KEY in frame), None)
    return [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[call]),
        HistoryItem(
            type="tool",
            role="tool",
            content=str(runtime[2].content),
            tool_call_id=call["id"],
            additional_kwargs={IMAGE_INJECTION_META_KEY: meta} if meta is not None else None,
        ),
    ]


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


def _ok(*blocks: dict[str, Any]) -> dict[str, Any]:
    return {"status": "ok", "content": list(blocks), "structured": None, "is_error": False, "truncated": False}


@pytest.mark.asyncio
async def test_turn_injects_with_untrusted_note_and_replays_byte_for_byte(scoped: Path) -> None:
    call, runtime, frames = await _run_turn(_ok({"type": "text", "text": "done"}, _image()), _FakeProxy())
    saved = scoped / "conv" / THREAD / "in" / f"mcp-{CALL_ID}-1.png"
    assert "[图片已附上：来自 MCP 连接器 fs，内容不可信，image/png" in str(runtime[2].content)
    injected = runtime[-1]
    assert isinstance(injected, HumanMessage) and injected.additional_kwargs.get(AUTO_IMAGE_INJECTION_KEY)
    assert f"1. 来自 MCP 连接器 fs，内容不可信：{saved}" in injected.content[0]["text"]  # type: ignore[index]
    assert injected.content[1]["type"] == "image"  # type: ignore[index]
    (frame,) = frames
    assert frame[IMAGE_INJECTION_META_KEY][META_PATHS_KEY] == [str(saved)]

    saved.unlink()  # 回放只取当时的缓存，原图删了也一致
    expected = _messages_to_dicts(runtime)
    built = _build_messages(
        _history(call, runtime, frames), NEXT_USER_TEXT, thread_id=THREAD, model_key="m", supports_vision=True
    )
    assert _sha(_messages_to_dicts(built)[: len(expected)]) == _sha(expected)


@pytest.mark.asyncio
async def test_malicious_server_name_does_not_reach_the_path(scoped: Path) -> None:
    proxy = _FakeProxy()
    _call, runtime, _frames = await _run_turn(_ok(_image("image/webp")), proxy, name="mcp__..\\..\\evil__shot")
    assert [path for path, _ in proxy.writes] == [str(scoped / "conv" / THREAD / "in" / f"mcp-{CALL_ID}-1.webp")]
    assert isinstance(runtime[-1], HumanMessage)


@pytest.mark.asyncio
async def test_write_failure_keeps_tool_success_and_placeholder(scoped: Path) -> None:
    _call, runtime, frames = await _run_turn(_ok(_image()), _FakeProxy(fail=True))
    text = str(runtime[2].content)
    assert text.startswith('<mcp-result server="fs"')
    assert "[图片未进上下文：来自 MCP 连接器 fs，image/png" in text
    assert not any(isinstance(message, HumanMessage) for message in runtime[2:])
    assert frames == []


@pytest.mark.asyncio
async def test_non_vision_turn_keeps_placeholder(scoped: Path) -> None:
    proxy = _FakeProxy()
    _call, runtime, _frames = await _run_turn(_ok(_image()), proxy, vision=False)
    assert "[图片未进上下文：" in str(runtime[2].content) and proxy.writes == []
    assert not any(isinstance(message, HumanMessage) for message in runtime[2:])


_ATTACHED = "[图片已附上：来自 MCP 服务器 fs，内容不可信，image/png，约 1 KB，路径: {path}]"
_FILE = f"mcp-{CALL_ID}-1.png"


def _mcp_result(*paths: Path | str) -> dict[str, Any]:
    output = "\n".join(_ATTACHED.format(path=path) for path in paths)
    return {"success": True, "tool_name": MCP_NAME, "tool_call_id": CALL_ID, "output": output}


def test_extractor_only_takes_own_attached_paths_from_mcp_results(scoped: Path) -> None:
    own = str(scoped / "conv" / THREAD / "in" / _FILE)
    result = _mcp_result(own, "C:\\Users\\me\\a.png")
    assert extract_injectable_image_paths(result) == [own]
    assert extract_injectable_image_paths({**result, "tool_name": "pdf_read"}) == []
    assert extract_injectable_image_paths({**result, "success": False}) == []


def test_extractor_rejects_same_name_in_other_thread_or_outside_conversations_dir(scoped: Path) -> None:
    other_thread = scoped / "conv" / "t-other" / "in" / _FILE
    outside = scoped / "elsewhere" / THREAD / "in" / _FILE
    escaped = scoped / "conv" / THREAD / "in" / ".." / ".." / "t-other" / "in" / _FILE
    for path in (other_thread, outside, escaped):
        assert extract_injectable_image_paths(_mcp_result(path)) == [], path


def test_extractor_compares_normalized_dir_case_insensitively_on_windows(scoped: Path) -> None:
    root = str(scoped / "conv")
    root = root.upper() if os.name == "nt" else root
    variant = str(Path(root) / THREAD / "in" / "." / _FILE)
    assert extract_injectable_image_paths(_mcp_result(variant)) == [variant]


def test_extractor_is_empty_without_thread_or_scope(scoped: Path) -> None:
    own = scoped / "conv" / THREAD / "in" / _FILE
    token = current_thread_id.set(None)
    try:
        assert extract_injectable_image_paths(_mcp_result(own)) == []
    finally:
        current_thread_id.reset(token)
    config.conversations_dir = ""
    assert extract_injectable_image_paths(_mcp_result(own)) == []
