"""工具截图回放同样先过图片路径守卫（Q161⑧）。

顺序：守卫 → 预算。回放决定里的路径落在宿主下发的合法根之外时：原位留占位，不查缓存映射、
不读盘、不占总额、不退回重算，也不抛 422。底层 ``_first_cached_row`` 同样拦一道，
``first_cached_data_url`` / ``first_cached_payload_size`` 对根外路径直接返回 None。
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from unittest import mock

import pytest
from PIL import Image

from app.agent.services import image_injection_replay
from app.agent.services.image_injection_constants import IMAGE_INJECTION_META_KEY, META_PATHS_KEY, META_TEXT_KEY
from app.api.agent import image_budget, image_payload_persistence
from app.api.agent.contracts import HistoryItem, ImageAttachment
from app.api.agent.image_attachment_media import resolve_attachment_block
from app.api.agent.image_media_constants import IMAGE_REPLAY_OUTSIDE_SCOPE_REASON
from app.api.agent.message_builder import _build_messages
from app.config import config
from app.tools.view_image_constants import AUTO_IMAGE_INJECTION_KEY

THREAD = "t-replay-guard"


@pytest.fixture
def dirs(tmp_path: Path) -> Iterator[tuple[Path, Path]]:
    """``(合法根内目录, 根外目录)``；user_root 下没有 worktrees，workspace_root 不下发。"""
    saved = (config.user_root, config.cache_dir, config.conversations_dir, config.workspace_root)
    inside, outside = tmp_path / "conversations" / THREAD / "out", tmp_path / "elsewhere"
    inside.mkdir(parents=True)
    outside.mkdir()
    config.user_root = config.cache_dir = str(tmp_path / "root")
    config.conversations_dir = str(tmp_path / "conversations")
    config.workspace_root = ""
    try:
        yield inside, outside
    finally:
        config.user_root, config.cache_dir, config.conversations_dir, config.workspace_root = saved


def _png(path: Path, side: int) -> ImageAttachment:
    Image.new("RGB", (side, side), (side % 256, 60, 90)).save(path, format="PNG")
    return ImageAttachment(path=str(path), name=path.name, mime_type="image/png")


def _size(att: ImageAttachment) -> int:
    """解析一次（落缓存与对照组，回放取的就是这份），返回计入总额的大小。"""
    return resolve_attachment_block(att, thread_id=THREAD, stream_id="", model_key="").b64_size


def _shot(paths: list[str], call_id: str) -> list[HistoryItem]:
    meta = {META_TEXT_KEY: f"附图 {call_id}", META_PATHS_KEY: paths}
    return [
        HistoryItem(role="ai", content="", tool_calls=[{"id": call_id, "name": "take_screenshot", "args": {}}]),
        HistoryItem(
            role="tool",
            content="\n".join(f"路径: {p}" for p in paths),
            tool_call_id=call_id,
            additional_kwargs={IMAGE_INJECTION_META_KEY: meta},
        ),
        HistoryItem(role="ai", content=f"看到了{call_id}"),
    ]


def _build(history: list[HistoryItem], budget: int) -> list:
    with mock.patch.object(image_budget, "REQUEST_IMAGE_BUDGET", budget):
        return _build_messages(history, "继续", None, thread_id=THREAD, supports_vision=True)


def _injections(msgs: list) -> list:
    return [m for m in msgs if getattr(m, "additional_kwargs", {}).get(AUTO_IMAGE_INJECTION_KEY)]


def _outside_note(path: str) -> dict:
    return image_budget.replay_image_not_sent_block(path, IMAGE_REPLAY_OUTSIDE_SCOPE_REASON)


def _spies():
    data = mock.MagicMock(wraps=image_injection_replay.first_cached_data_url)
    size = mock.MagicMock(wraps=image_injection_replay.first_cached_payload_size)
    return data, size


def test_in_scope_replay_still_injects(dirs: tuple[Path, Path]) -> None:
    inside, _ = dirs
    shot = _png(inside / "shot.png", 21)
    msgs = _build(_shot([shot.path], "c0"), _size(shot))
    (injection,) = _injections(msgs)
    assert [b["type"] for b in injection.content[1:]] == ["image"]


def test_outside_scope_replay_is_placeholder_without_any_read(dirs: tuple[Path, Path]) -> None:
    _, outside = dirs
    rogue = _png(outside / "rogue.png", 21)
    data, size = _spies()
    with (
        mock.patch.object(image_injection_replay, "first_cached_data_url", data),
        mock.patch.object(image_injection_replay, "first_cached_payload_size", size),
        mock.patch.object(image_injection_replay, "tool_image_injection") as recompute,
        mock.patch.object(image_payload_persistence.sqlite3, "connect") as connect,
        mock.patch.object(Image, "open") as pil_open,
    ):
        msgs = _build(_shot([rogue.path], "c0"), 10**9)  # 不抛 422
    data.assert_not_called()
    size.assert_not_called()
    recompute.assert_not_called()
    connect.assert_not_called()
    pil_open.assert_not_called()
    (injection,) = _injections(msgs)
    assert injection.content[1:] == [_outside_note(rogue.path)]


def test_rejected_image_does_not_crowd_out_later_legal_image_in_same_group(dirs: tuple[Path, Path]) -> None:
    inside, outside = dirs
    rogue, legal = _png(outside / "rogue.png", 30), _png(inside / "legal.png", 21)
    data, size = _spies()
    with (
        mock.patch.object(image_injection_replay, "first_cached_data_url", data),
        mock.patch.object(image_injection_replay, "first_cached_payload_size", size),
    ):
        msgs = _build(_shot([rogue.path, legal.path], "c0"), _size(legal))  # 额度恰好只够合法图
    assert [c.args[0].path for c in data.call_args_list] == [legal.path]
    assert [c.args[0].path for c in size.call_args_list] == [legal.path]
    (injection,) = _injections(msgs)
    assert injection.content[1] == _outside_note(rogue.path)
    assert injection.content[2]["type"] == "image"


def test_rejected_newer_group_does_not_consume_budget_of_older_legal_group(dirs: tuple[Path, Path]) -> None:
    inside, outside = dirs
    legal, rogue = _png(inside / "legal.png", 21), _png(outside / "rogue.png", 30)
    history = [*_shot([legal.path], "c0"), *_shot([rogue.path], "c1")]  # 根外的更新，先分配
    msgs = _build(history, _size(legal))
    older, newer = _injections(msgs)
    assert newer.content[1:] == [_outside_note(rogue.path)]
    assert [b["type"] for b in older.content[1:]] == ["image"]


def test_admits_rejects_outside_scope_without_reading_or_charging(dirs: tuple[Path, Path]) -> None:
    _, outside = dirs
    rogue = _png(outside / "rogue.png", 21)
    budget = image_budget.RequestImageBudget(10**9)
    before = budget.checkpoint()
    with mock.patch.object(image_injection_replay, "first_cached_payload_size") as size:
        assert image_injection_replay._admits(budget, rogue, thread_id=THREAD) is False
    size.assert_not_called()
    assert budget.checkpoint() == before


def test_outside_scope_meta_does_not_fall_back_to_recompute_or_resolve(dirs: tuple[Path, Path]) -> None:
    _, outside = dirs
    rogue = _png(outside / "rogue.png", 21)
    budget = image_budget.RequestImageBudget(10**9)
    before = budget.checkpoint()
    with (
        mock.patch.object(image_injection_replay, "tool_image_injection") as recompute,
        mock.patch("app.api.agent.image_payload_store.resolve_allowed_image_path") as resolve,
    ):
        rebuilt = image_injection_replay._message_from_meta(
            {META_TEXT_KEY: "附图", META_PATHS_KEY: [rogue.path]}, thread_id=THREAD, budget=budget
        )
    recompute.assert_not_called()
    resolve.assert_not_called()
    assert rebuilt is not None
    assert rebuilt.content[1:] == [_outside_note(rogue.path)]
    assert budget.checkpoint() == before


def test_cache_readers_return_none_for_outside_scope_even_with_a_mapping(
    dirs: tuple[Path, Path], tmp_path: Path
) -> None:
    inside, _ = dirs
    att = _png(inside / "mapped.png", 21)
    assert _size(att) > 0  # 根内时落了映射与缓存文件
    assert image_payload_persistence.first_cached_payload_size(att, thread_id=THREAD)
    config.conversations_dir = str(tmp_path / "another-root")  # 同一路径如今落在根外
    (tmp_path / "another-root").mkdir()
    with (
        mock.patch.object(image_payload_persistence.sqlite3, "connect") as connect,
        mock.patch.object(Path, "read_text") as read_text,
    ):
        assert image_payload_persistence.first_cached_data_url(att, thread_id=THREAD) is None
        assert image_payload_persistence.first_cached_payload_size(att, thread_id=THREAD) is None
        assert image_payload_persistence._first_cached_row(att, thread_id=THREAD, log=mock.MagicMock()) is None
    connect.assert_not_called()
    read_text.assert_not_called()


def test_cache_readers_return_none_when_scope_not_issued(dirs: tuple[Path, Path]) -> None:
    inside, _ = dirs
    att = _png(inside / "mapped.png", 21)
    _size(att)
    config.conversations_dir = ""  # 未下发：fail-closed
    with mock.patch.object(image_payload_persistence.sqlite3, "connect") as connect:
        assert image_payload_persistence.first_cached_data_url(att, thread_id=THREAD) is None
    connect.assert_not_called()
