"""工具截图回放计入跨轮总额（`REQUEST_IMAGE_BUDGET`）。

顺序：当前轮用户图片 → 其余图片（历史用户图片与工具截图回放）按在消息序列里的位置由新到旧；
同一轮里用户图在前、该轮截图在后，所以截图更新。任何一张放不下，它和更早的图片只留中性占位，
不读 payload、不抛异常。回放原有的张数上限仍是第二道约束。
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from unittest import mock

import pytest
from PIL import Image

from app.agent.services import image_injection_replay
from app.agent.services.image_injection_constants import IMAGE_INJECTION_META_KEY, META_PATHS_KEY, META_TEXT_KEY
from app.api.agent import image_budget
from app.api.agent.contracts import HistoryItem, ImageAttachment
from app.api.agent.image_attachment_media import resolve_attachment_block
from app.api.agent.image_media_constants import (
    IMAGE_OVER_REQUEST_LIMIT_REASON,
    IMAGE_REPLAY_OVER_REQUEST_LIMIT_REASON,
)
from app.api.agent.message_builder import _build_messages
from app.config import config
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.tools.view_image_constants import AUTO_IMAGE_INJECTION_KEY, MAX_IMAGES_PER_INJECTION

THREAD = "t-replay-budget"
_SYSTEM_PREFIX = "[System"
_PLAIN_TURNS_BETWEEN = 10


@pytest.fixture(autouse=True)
def scoped(tmp_path: Path) -> Iterator[Path]:
    saved = (config.user_root, config.cache_dir, config.conversations_dir)
    config.user_root = config.cache_dir = str(tmp_path / "root")
    config.conversations_dir = str(tmp_path)  # Q161⑧：截图与用户图都写在 tmp_path，须落在合法根内
    try:
        yield tmp_path
    finally:
        config.user_root, config.cache_dir, config.conversations_dir = saved


def _png(path: Path, side: int) -> ImageAttachment:
    Image.new("RGB", (side, side), (side % 256, 30, 30)).save(path, format="PNG")
    return ImageAttachment(path=str(path), name=path.name, mime_type="image/png")


def _size(att: ImageAttachment) -> int:
    """解析一次（顺带落缓存与对照组，回放按决定取的就是这份），返回计入总额的大小。"""
    return resolve_attachment_block(att, thread_id=THREAD, stream_id="", model_key="").b64_size


def _user(att: ImageAttachment, label: str) -> list[HistoryItem]:
    return [
        HistoryItem(role="human", content=label, image_attachments=[att]),
        HistoryItem(role="ai", content=f"答{label}"),
    ]


def _shot(paths: list[str], call_id: str, *, with_meta: bool = True) -> list[HistoryItem]:
    output = "\n".join(f"路径: {p}" for p in paths)
    meta = {META_TEXT_KEY: f"附图 {call_id}", META_PATHS_KEY: paths}
    return [
        HistoryItem(role="ai", content="", tool_calls=[{"id": call_id, "name": "take_screenshot", "args": {}}]),
        HistoryItem(
            role="tool",
            content=output,
            tool_call_id=call_id,
            additional_kwargs={IMAGE_INJECTION_META_KEY: meta} if with_meta else None,
        ),
        HistoryItem(role="ai", content=f"看到了{call_id}"),
    ]


def _plain(count: int) -> list[HistoryItem]:
    items: list[HistoryItem] = []
    for i in range(count):
        items += [HistoryItem(role="human", content=f"闲聊{i}"), HistoryItem(role="ai", content=f"嗯{i}")]
    return items


def _build(history: list[HistoryItem], budget: int, current: list[ImageAttachment] | None = None) -> list:
    with mock.patch.object(image_budget, "REQUEST_IMAGE_BUDGET", budget):
        return _build_messages(history, "继续", current, thread_id=THREAD, supports_vision=True)


def _injections(msgs: list) -> list[HumanMessage]:
    return [m for m in msgs if isinstance(m, HumanMessage) and m.additional_kwargs.get(AUTO_IMAGE_INJECTION_KEY)]


def _user_humans(msgs: list) -> list[HumanMessage]:
    return [
        m for m in msgs if isinstance(m, HumanMessage) and isinstance(m.content, list) and m not in _injections(msgs)
    ]


def _image_types(message: HumanMessage) -> list[str]:
    return [block["type"] for block in message.content[1:]]


def _replay_note(path: str) -> dict:
    return image_budget.replay_image_not_sent_block(path)


def test_user_and_replay_over_budget_drop_only_the_oldest(scoped: Path) -> None:
    old, new = _png(scoped / "u0.png", 20), _png(scoped / "u2.png", 22)
    shot = _png(scoped / "s1.png", 21)
    history = [*_user(old, "旧"), *_shot([shot.path], "c1"), *_user(new, "新")]
    msgs = _build(history, _size(new) + _size(shot) + _size(old) - 1)

    (injection,) = _injections(msgs)
    assert _image_types(injection) == ["image"]
    users = _user_humans(msgs)
    assert [b["type"] for b in users[1].content] == ["text", "image"]
    assert users[0].content[1] == image_budget.image_not_sent_block(old, IMAGE_OVER_REQUEST_LIMIT_REASON)


def test_current_turn_images_come_before_replay(scoped: Path) -> None:
    shot = _png(scoped / "s0.png", 21)
    current = _png(scoped / "now.png", 24)
    msgs = _build(_shot([shot.path], "c0"), _size(current) + _size(shot) - 1, [current])

    assert [b["type"] for b in msgs[-1].content] == ["text", "image"]
    (injection,) = _injections(msgs)
    assert injection.content[1:] == [_replay_note(shot.path)]
    assert IMAGE_REPLAY_OVER_REQUEST_LIMIT_REASON in injection.content[1]["text"]
    assert _SYSTEM_PREFIX not in injection.content[1]["text"]


def test_recent_user_image_beats_a_screenshot_ten_turns_older(scoped: Path) -> None:
    shot = _png(scoped / "old-shot.png", 21)
    last = _png(scoped / "last.png", 22)
    history = [*_shot([shot.path], "c0"), *_plain(_PLAIN_TURNS_BETWEEN), *_user(last, "上一轮")]
    msgs = _build(history, _size(last) + _size(shot) - 1)

    assert [b["type"] for b in _user_humans(msgs)[0].content] == ["text", "image"]
    assert _injections(msgs)[0].content[1:] == [_replay_note(shot.path)]


def test_replay_is_newer_than_the_user_image_of_its_own_turn(scoped: Path) -> None:
    user = _png(scoped / "u.png", 20)
    shot = _png(scoped / "s.png", 21)
    history = [HistoryItem(role="human", content="截个图", image_attachments=[user]), *_shot([shot.path], "c0")]
    msgs = _build(history, _size(user) + _size(shot) - 1)

    assert _image_types(_injections(msgs)[0]) == ["image"]
    assert _user_humans(msgs)[0].content[1] == image_budget.image_not_sent_block(user, IMAGE_OVER_REQUEST_LIMIT_REASON)


def test_dropped_replay_never_reads_the_payload(scoped: Path) -> None:
    keep, drop = _png(scoped / "keep.png", 22), _png(scoped / "drop.png", 21)
    _size(drop)
    history = [*_shot([drop.path], "c0"), *_shot([keep.path], "c1")]
    spy = mock.MagicMock(wraps=image_injection_replay.first_cached_data_url)
    with mock.patch.object(image_injection_replay, "first_cached_data_url", spy):
        msgs = _build(history, _size(keep))
    assert [call.args[0].path for call in spy.call_args_list] == [keep.path]
    assert [m.content[1:] for m in _injections(msgs)][0] == [_replay_note(drop.path)]


def test_replay_that_does_not_fit_is_judged_from_metadata_before_reading(scoped: Path) -> None:
    big = _png(scoped / "big.png", 40)
    spy = mock.MagicMock(wraps=image_injection_replay.first_cached_data_url)
    with mock.patch.object(image_injection_replay, "first_cached_data_url", spy):
        msgs = _build(_shot([big.path], "c0"), _size(big) // 2)
    assert spy.call_count == 0
    assert _injections(msgs)[0].content[1:] == [_replay_note(big.path)]


def test_exhausted_budget_skips_legacy_recompute_and_payload_reads(scoped: Path) -> None:
    shot = _png(scoped / "legacy.png", 21)
    with (
        mock.patch.object(image_injection_replay, "tool_image_injection") as recompute,
        mock.patch.object(image_injection_replay, "first_cached_data_url") as cached,
    ):
        msgs = _build(_shot([shot.path], "c0", with_meta=False), 0)
    recompute.assert_not_called()
    cached.assert_not_called()
    assert _injections(msgs)[0].content == [_replay_note(shot.path)]


def test_replay_failure_keeps_text_results_without_raising(scoped: Path) -> None:
    shot = _png(scoped / "s.png", 21)
    with mock.patch.object(image_injection_replay, "first_cached_data_url", side_effect=RuntimeError("disk")):
        msgs = _build(_shot([shot.path], "c0"), _size(shot) * 2)
    assert _injections(msgs) == []
    assert [m.type for m in msgs] == ["ai", "tool", "ai", "human"]


def test_replay_count_limit_still_applies_and_capped_images_cost_nothing(scoped: Path) -> None:
    shots = [_png(scoped / f"s{i}.png", 16 + i) for i in range(MAX_IMAGES_PER_INJECTION + 2)]
    allowed = sum(_size(att) for att in shots[:MAX_IMAGES_PER_INJECTION])
    msgs = _build(_shot([att.path for att in shots], "c0", with_meta=False), allowed)
    (injection,) = _injections(msgs)
    assert _image_types(injection) == ["image"] * MAX_IMAGES_PER_INJECTION


def test_standalone_replay_without_deferred_keeps_its_own_limits_only(scoped: Path) -> None:
    shot = _png(scoped / "s.png", 21)
    _size(shot)
    history = _shot([shot.path], "c0")
    messages = [
        AIMessage(content="", tool_calls=[{"id": "c0", "name": "take_screenshot", "args": {}}]),
        ToolMessage(content=history[1].content, tool_call_id="c0"),
    ]
    with mock.patch.object(image_budget, "REQUEST_IMAGE_BUDGET", 0):
        plain = image_injection_replay.replay_tool_image_injections(
            messages, supports_vision=True, thread_id=THREAD, history=history
        )
    assert _image_types(_injections(plain)[0]) == ["image"]
