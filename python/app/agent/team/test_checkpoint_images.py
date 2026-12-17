from app.agent.team.checkpoint_images import trim_member_checkpoint_images
from app.primitives.messages import HumanMessage


def _image(data: str = "AAAA") -> dict:
    return {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": data}}


def _shot(paths: list[str], images: list[dict]) -> HumanMessage:
    lines = ["[系统自动附图] 以下图片来自工具：", *[f"{index}. {path}" for index, path in enumerate(paths, start=1)]]
    return HumanMessage(content=[{"type": "text", "text": "\n".join(lines)}, *images])


def test_keeps_only_the_two_newest_raw_images() -> None:
    older = _shot(["D:/a.png", "D:/b.png"], [_image("old-a"), _image("old-b")])
    newer = _shot(["D:/c.png"], [_image("new-c")])
    trimmed = trim_member_checkpoint_images([older, newer])

    assert trimmed[1] is newer
    assert [block.get("type") for block in trimmed[0].content] == ["text", "text", "image"]
    assert trimmed[0].content[1]["text"] == "[图片已省略：D:/a.png]"
    assert trimmed[0].content[2]["source"]["data"] == "old-b"
    assert trimmed[1].content[-1]["source"]["data"] == "new-c"


def test_leaves_messages_untouched_when_within_budget() -> None:
    messages = [_shot(["D:/a.png"], [_image()]), HumanMessage(content="文字")]
    assert trim_member_checkpoint_images(messages) is messages


def test_http_image_urls_are_not_treated_as_raw_payload() -> None:
    remote = HumanMessage(content=[{"type": "image", "source": {"type": "url", "url": "https://example/a.png"}}])
    local = [_shot([f"D:/{index}.png"], [_image(str(index))]) for index in range(3)]
    trimmed = trim_member_checkpoint_images([remote, *local])
    assert trimmed[0] is remote
    assert trimmed[1].content[-1]["type"] == "text"
