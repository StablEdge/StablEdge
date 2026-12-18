"""单条消息图片额度：超出额度跳过并占位告知，不再当成「恢复失败」返回 422。

恢复失败（payload 读不出来）仍走 422，见 `test_message_builder` 的
`test_unreadable_current_image_aborts_message_build` / `test_unrecoverable_history_image_aborts_before_current_or_dab`。
"""

from __future__ import annotations

import random
from pathlib import Path
from unittest import mock

import pytest
from PIL import Image

from app.agent.prompts.definition import BODY_TAG, compose_message
from app.api.agent import image_budget
from app.api.agent.contracts import HistoryItem, ImageAttachment
from app.api.agent.image_attachment_media import resolve_attachment_block
from app.api.agent.image_media_constants import IMAGE_OVER_MESSAGE_LIMIT_REASON, IMAGE_OVER_REQUEST_LIMIT_REASON
from app.api.agent.message_builder import _build_messages

# 图片都写在 tmp_path（系统临时目录下）；Q161⑧ 路径守卫要求它落在已下发的合法根里。
pytestmark = pytest.mark.usefixtures("image_roots_in_temp")

_BODY_CLOSE = f"</{BODY_TAG}>"
_SYSTEM_PREFIX = "[System"


def _png(path: Path, *, side: int, noisy: bool = False) -> ImageAttachment:
    img = Image.new("RGB", (side, side), (200, 30, 30))
    if noisy:
        rng = random.Random(side)
        img.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(side * side)])
    img.save(path, format="PNG")
    return ImageAttachment(path=str(path), name=path.name, mime_type="image/png")


def _size(att: ImageAttachment) -> int:
    return resolve_attachment_block(att, thread_id="", stream_id="", model_key="").b64_size


def _summary(count: int) -> str:
    return image_budget.image_over_limit_summary_block(count)["text"]


def _budget(value: int):
    return mock.patch.object(image_budget, "TOTAL_IMAGE_BUDGET", value)


def _request_budget(value: int):
    return mock.patch.object(image_budget, "REQUEST_IMAGE_BUDGET", value)


def _turns(atts: list[ImageAttachment]) -> list[HistoryItem]:
    history: list[HistoryItem] = []
    for i, att in enumerate(atts):
        history.append(HistoryItem(role="human", content=f"第{i}轮", image_attachments=[att]))
        history.append(HistoryItem(role="ai", content=f"答{i}"))
    return history


def _types(message) -> list[str]:
    return [b["type"] for b in message.content]


@pytest.fixture
def three(tmp_path: Path) -> list[ImageAttachment]:
    return [_png(tmp_path / f"p{i}.png", side=16 + i) for i in range(3)]


def test_exactly_at_budget_sends_every_image(three: list[ImageAttachment]) -> None:
    with _budget(sum(_size(att) for att in three)):
        blocks = _build_messages(None, "三张", three)[-1].content
    assert [b["type"] for b in blocks] == ["text", "image", "image", "image"]
    assert IMAGE_OVER_MESSAGE_LIMIT_REASON not in str(blocks)


def test_one_image_over_budget_is_replaced_in_place_and_counted(three: list[ImageAttachment]) -> None:
    with _budget(_size(three[0]) + _size(three[1])):
        blocks = _build_messages(None, "三张", three)[-1].content
    assert [b["type"] for b in blocks] == ["text", "image", "image", "text", "text"]
    assert blocks[3] == image_budget.image_not_sent_block(three[2], IMAGE_OVER_MESSAGE_LIMIT_REASON)
    assert three[2].name in blocks[3]["text"]
    assert blocks[4]["text"] == _summary(1)


def test_all_images_over_budget_are_skipped_without_422(three: list[ImageAttachment]) -> None:
    with _budget(0):
        blocks = _build_messages(None, "三张", three)[-1].content
    assert [b["type"] for b in blocks] == ["text"] * 5
    assert [three[i].name in blocks[i + 1]["text"] for i in range(3)] == [True] * 3
    assert blocks[-1]["text"] == _summary(3)


def test_later_smaller_image_still_fits_after_a_skip(tmp_path: Path) -> None:
    big = _png(tmp_path / "big.png", side=64, noisy=True)
    small = _png(tmp_path / "small.png", side=8)
    assert _size(small) < _size(big)
    with _budget(_size(small)):
        blocks = _build_messages(None, "两张", [big, small])[-1].content
    assert [b["type"] for b in blocks] == ["text", "text", "image", "text"]
    assert big.name in blocks[1]["text"]
    assert blocks[-1]["text"] == _summary(1)


def test_notice_sits_inside_body_and_is_not_a_system_notice(three: list[ImageAttachment]) -> None:
    content = compose_message(head={"time": "t"}, body="看图", foot={"notice": "n"})
    with _budget(_size(three[0])):
        blocks = _build_messages(None, content, three)[-1].content
    texts = [b["text"] for b in blocks if b["type"] == "text"]
    body_close = next(i for i, text in enumerate(texts) if text.startswith(_BODY_CLOSE))
    notes = texts[1:body_close]
    assert notes[-1] == _summary(2)
    assert all(_SYSTEM_PREFIX not in note for note in notes)
    assert [b["type"] for b in blocks] == ["text", "image", "text", "text", "text", "text"]


def test_history_over_budget_keeps_placeholder_but_no_summary(three: list[ImageAttachment]) -> None:
    with _budget(_size(three[0])):
        msgs = _build_messages(
            [HistoryItem(role="human", content="旧", image_attachments=three), HistoryItem(role="ai", content="答")],
            "继续",
            supports_vision=True,
        )
    blocks = msgs[0].content
    assert [b["type"] for b in blocks] == ["text", "image", "text", "text"]
    assert _summary(2) not in str(msgs)


# ── 跨轮总额（REQUEST_IMAGE_BUDGET）─────────────────────────────────────────────────────────────


def test_request_budget_for_two_turns_drops_the_oldest_history_turn(three: list[ImageAttachment]) -> None:
    with _request_budget(_size(three[1]) + _size(three[2])):
        msgs = _build_messages(_turns(three), "继续", supports_vision=True)
    humans = [m for m in msgs if m.type == "human"]
    assert [_types(m) for m in humans[:3]] == [["text", "text"], ["text", "image"], ["text", "image"]]
    assert humans[0].content[1] == image_budget.image_not_sent_block(three[0], IMAGE_OVER_REQUEST_LIMIT_REASON)
    assert humans[-1].content == "继续"
    assert _SYSTEM_PREFIX not in str(humans[0].content)


def test_current_turn_is_served_before_history(three: list[ImageAttachment], tmp_path: Path) -> None:
    current = _png(tmp_path / "now.png", side=20)
    with _request_budget(_size(current) + _size(three[2])):
        msgs = _build_messages(_turns(three), "看新图", [current], supports_vision=True)
    humans = [m for m in msgs if m.type == "human"]
    assert _types(humans[-1]) == ["text", "image"]
    assert [_types(m) for m in humans[:3]] == [["text", "text"], ["text", "text"], ["text", "image"]]


def test_current_turn_alone_over_request_budget_follows_message_rule(three: list[ImageAttachment]) -> None:
    with _request_budget(_size(three[0])):
        msgs = _build_messages(_turns(three[:1]), "三张", three, supports_vision=True)
    current = msgs[-1].content
    assert [b["type"] for b in current] == ["text", "image", "text", "text", "text"]
    assert current[-1]["text"] == _summary(2)
    assert _types(msgs[0]) == ["text", "text"]


def test_dropped_history_images_are_never_resolved(three: list[ImageAttachment]) -> None:
    gone = ImageAttachment(path="D:/gone/oldest.png", name="oldest.png")
    atts = [gone, *three[1:]]
    with (
        _request_budget(_size(three[1]) + _size(three[2])),
        mock.patch.object(image_budget, "resolve_attachment_block", wraps=resolve_attachment_block) as spy,
    ):
        msgs = _build_messages(_turns(atts), "继续", supports_vision=True)
    resolved = [call.args[0] for call in spy.call_args_list]
    assert gone not in resolved
    assert resolved == [three[2], three[1]]
    assert gone.name in msgs[0].content[1]["text"]


def test_exhausted_request_budget_skips_resolve_for_all_older_turns(three: list[ImageAttachment]) -> None:
    with (
        _request_budget(0),
        mock.patch.object(image_budget, "resolve_attachment_block", wraps=resolve_attachment_block) as spy,
    ):
        msgs = _build_messages(_turns(three), "继续", supports_vision=True)
    assert spy.call_count == 0
    assert all(_types(m) == ["text", "text"] for m in msgs if m.type == "human" and isinstance(m.content, list))
