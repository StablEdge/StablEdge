"""附图回放一致性：轮内 tool_node 插入的附图消息，与下一轮按落库的附图决定重建的逐字节一致。

附图决定（文字索引原文 + 实际附上的路径）随 ``tool_result_reminder`` 帧落库；回放只取当时的图片
缓存，不重读文件、不重新压缩，图片文件删了也一致。缓存取不到时打 ``IMAGE_REPLAY_CACHE_MISS`` 并退回
重算；没有决定的旧数据仍按工具输出文本重算；非多模态模型两边都不附图。
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from PIL import Image

from app.agent.constants import CUSTOM_EVENT_TOOL_RESULT_REMINDER
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_execution as tool_execution_module
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_confirm_result import ToolConfirmationResult
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services import image_injection_replay
from app.agent.services.image_injection_constants import (
    IMAGE_INJECTION_META_KEY,
    IMAGE_REPLAY_CACHE_MISS,
    META_PATHS_KEY,
)
from app.api.agent.contracts import HistoryItem
from app.api.agent.image_payload_store import IMAGE_CACHE_DIRNAME
from app.api.agent.message_builder import _build_messages
from app.api.agent.stream_chunks import tool_result_reminder_fields
from app.api.agent.stream_event_policy import PLUGIN_TOOL_EVENT_NAMES
from app.config import config
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage
from app.runtime.context import current_thread_id
from app.tools.view_image_constants import AUTO_IMAGE_INJECTION_KEY, VIEW_IMAGE_TOOL_NAME
from app.tools.view_image_tool import view_image

THREAD = "t-img"
MODEL = "m"
USER_TEXT = "看看这张图"
NEXT_USER_TEXT = "好的"


@pytest.fixture
def scoped(tmp_path: Path) -> Iterator[Path]:
    """临时 user_root（图片缓存与对照组落库都在这里）+ 当前对话 id。"""
    saved = (config.user_root, config.cache_dir, config.conversations_dir)
    config.user_root = config.cache_dir = str(tmp_path / "root")
    config.conversations_dir = str(tmp_path)
    token = current_thread_id.set(THREAD)
    try:
        yield tmp_path
    finally:
        current_thread_id.reset(token)
        config.user_root, config.cache_dir, config.conversations_dir = saved


def _write_png(path: Path) -> str:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 30, 30)).save(buf, format="PNG")
    path.write_bytes(buf.getvalue())
    return str(path)


async def _approve(*_args: Any, **_kwargs: Any) -> ToolConfirmationResult:
    return ToolConfirmationResult()


async def _run_turn(call: dict, *, vision: bool) -> tuple[list[BaseMessage], list[dict]]:
    """真跑 tool_node，返回轮内消息与流层转发的 ``tool_result_reminder`` 帧字段。"""
    custom: list[dict] = []

    async def record(name, data, **_kwargs):  # noqa: ARG001, ANN001
        custom.append({"name": name, "data": data})

    state = {
        "messages": [AIMessage(content="", tool_calls=[call])],
        "tool_results": [],
        "chat_mode": "agent",
        "safety_confirmation_override": False,
        "model_supports_vision": vision,
        "model_config": {"agent": MODEL},
    }
    with (
        patch.object(tool_execution_module, "confirm_before_run", _approve),
        patch.object(tool_node_module, "dispatch", record),
        patch.object(definition_reminder, "dispatch", record),
    ):
        update = await make_tool_node([view_image])(state, {"metadata": {"thread_id": THREAD}})  # type: ignore[arg-type]
    runtime: list[BaseMessage] = [HumanMessage(content=USER_TEXT), AIMessage(content="", tool_calls=[call])]
    runtime += update["messages"]
    frames = [
        tool_result_reminder_fields(item["data"], PLUGIN_TOOL_EVENT_NAMES)
        for item in custom
        if item["name"] == CUSTOM_EVENT_TOOL_RESULT_REMINDER
    ]
    return runtime, frames


def _history(call: dict, runtime: list[BaseMessage], frames: list[dict], *, with_meta: bool = True) -> list:
    """前端落库：附图决定从 reminder 帧存进结果段，回放时作为 tool 历史项的 additional_kwargs 交回。"""
    meta = next((frame[IMAGE_INJECTION_META_KEY] for frame in frames if IMAGE_INJECTION_META_KEY in frame), None)
    return [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[call]),
        HistoryItem(
            type="tool",
            role="tool",
            content=str(runtime[2].content),
            tool_call_id=call["id"],
            additional_kwargs={IMAGE_INJECTION_META_KEY: meta} if with_meta and meta is not None else None,
        ),
    ]


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


def _replayed(history: list, *, vision: bool = True) -> list[dict]:
    built = _build_messages(history, NEXT_USER_TEXT, thread_id=THREAD, model_key=MODEL, supports_vision=vision)
    return _messages_to_dicts(built)


def _call(paths: list[str]) -> dict:
    return {"id": "c-img", "name": VIEW_IMAGE_TOOL_NAME, "args": {"paths": paths}}


@pytest.mark.asyncio
async def test_replayed_injection_matches_the_turn_byte_for_byte(scoped: Path) -> None:
    call = _call([_write_png(scoped / "shot.png")])
    runtime, frames = await _run_turn(call, vision=True)
    assert isinstance(runtime[-1], HumanMessage) and runtime[-1].additional_kwargs.get(AUTO_IMAGE_INJECTION_KEY)
    (frame,) = frames
    assert frame["call_id"] == call["id"] and frame[IMAGE_INJECTION_META_KEY][META_PATHS_KEY] == call["args"]["paths"]

    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(_history(call, runtime, frames))[: len(expected)]) == _sha(expected)


@pytest.mark.asyncio
async def test_deleted_image_file_still_replays_from_the_cache(scoped: Path) -> None:
    shot = scoped / "shot.png"
    call = _call([_write_png(shot)])
    runtime, frames = await _run_turn(call, vision=True)
    shot.unlink()

    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(_history(call, runtime, frames))[: len(expected)]) == _sha(expected)


@pytest.mark.asyncio
async def test_cache_miss_logs_the_label_and_falls_back_to_recomputing(
    scoped: Path, caplog: pytest.LogCaptureFixture
) -> None:
    call = _call([_write_png(scoped / "shot.png")])
    runtime, frames = await _run_turn(call, vision=True)
    shutil.rmtree(Path(str(config.user_root)))

    with caplog.at_level(logging.WARNING, logger=image_injection_replay.__name__):
        replayed = _replayed(_history(call, runtime, frames))
    assert any(IMAGE_REPLAY_CACHE_MISS in record.getMessage() for record in caplog.records)
    # 文件还在：退回重算，压缩参数不变，结果仍与轮内一致。
    expected = _messages_to_dicts(runtime)
    assert _sha(replayed[: len(expected)]) == _sha(expected)
    assert (Path(str(config.user_root)) / IMAGE_CACHE_DIRNAME).is_dir()


@pytest.mark.asyncio
async def test_non_vision_model_attaches_nothing_on_either_side(scoped: Path) -> None:
    call = _call([_write_png(scoped / "shot.png")])
    runtime, frames = await _run_turn(call, vision=False)
    assert not any(isinstance(message, HumanMessage) for message in runtime[2:])
    (frame,) = frames
    assert frame[IMAGE_INJECTION_META_KEY][META_PATHS_KEY] == []

    history = _history(call, runtime, frames)
    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(history, vision=False)[: len(expected)]) == _sha(expected)
    # 落库的决定是「没附图」：即使下一轮换成多模态模型，这一组也不补图（与当时发出的一致）。
    assert _sha(_replayed(history, vision=True)[: len(expected)]) == _sha(expected)


@pytest.mark.asyncio
async def test_legacy_history_without_the_decision_recomputes_from_the_output(scoped: Path) -> None:
    call = _call([_write_png(scoped / "shot.png")])
    runtime, frames = await _run_turn(call, vision=True)
    history = _history(call, runtime, frames, with_meta=False)
    assert history[2].additional_kwargs is None

    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(history)[: len(expected)]) == _sha(expected)


def test_malformed_decision_is_ignored() -> None:
    assert image_injection_replay.injection_meta({IMAGE_INJECTION_META_KEY: {"text": 1, "paths": []}}) is None
    assert image_injection_replay.injection_meta({IMAGE_INJECTION_META_KEY: {"text": "", "paths": [3]}}) is None
    assert image_injection_replay.injection_meta(None) is None
