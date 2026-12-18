"""模型图片通道白名单回归：SVG / 非白名单格式绝不进 image block。

覆盖：
- `image_block_from_data_url`：白名单四种照常、带 charset 参数 / 大小写混合 / `image/jpg` 归一、
  svg / bmp / 未知远程扩展名返回 None；
- `_build_messages`：SVG 附件（含大小写混合扩展名）原位降级为文本说明，不抛 422；
  bmp 经 PIL 转 JPEG 正常进 image block；bmp 转码失败（无 PIL 兜底保留 image/bmp）被拦下降级；
- `inject_images`（工具结果 / 截图回流）：svg → vector_text、非白名单编码 → unsupported_format；
- `view_image` / `analyze_image` 的 SVG 提示文案。
"""

from __future__ import annotations

import io
from pathlib import Path
from unittest import mock

import pytest
from PIL import Image

from app.agent.services import image_injection
from app.agent.services.image_injection import build_injection_message, inject_images
from app.agent.services.image_injection_constants import STATUS_UNSUPPORTED_FORMAT, STATUS_VECTOR_TEXT
from app.api.agent import image_payload_store
from app.api.agent.contracts import HistoryItem, ImageAttachment
from app.api.agent.image_media_constants import MODEL_IMAGE_MEDIA_TYPES, VIEW_IMAGE_SVG_HINT
from app.api.agent.image_payload_blocks import (
    image_block_from_data_url,
    is_model_image_media_type,
    normalize_media_type,
)
from app.api.agent.message_builder import _build_messages
from app.tools import image_analysis
from app.tools.view_image_tool import view_image

# Q161⑧：图片读取限定宿主下发根，tmp 目录需显式登记为对话根。
pytestmark = pytest.mark.usefixtures("image_roots_in_temp")
_SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>'


def _write_svg(path: Path) -> str:
    path.write_text(_SVG_TEXT, encoding="utf-8")
    return str(path)


def _write_raster(path: Path, fmt: str) -> str:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (10, 120, 200)).save(buf, format=fmt)
    path.write_bytes(buf.getvalue())
    return str(path)


# ---------------------------------------------------------------------------
# image_block_from_data_url
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("media_type", sorted(MODEL_IMAGE_MEDIA_TYPES))
def test_whitelisted_media_types_keep_their_block(media_type: str) -> None:
    block = image_block_from_data_url(f"data:{media_type};base64,QUJD")
    assert block == {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": "QUJD"}}


@pytest.mark.parametrize(
    ("data_url", "expected"),
    [
        ("data:image/png;charset=utf-8;base64,QUJD", "image/png"),
        ("data:IMAGE/PNG;base64,QUJD", "image/png"),
        ("data:Image/Jpg;base64,QUJD", "image/jpeg"),
        ("DATA:image/webp ; charset=binary;BASE64,QUJD", "image/webp"),
    ],
)
def test_media_type_params_and_case_are_normalized(data_url: str, expected: str) -> None:
    block = image_block_from_data_url(data_url)
    assert block is not None
    assert block["source"]["media_type"] == expected
    assert block["source"]["data"] == "QUJD"


@pytest.mark.parametrize(
    "data_url",
    [
        "data:image/svg+xml;base64,QUJD",
        "data:image/svg+xml;charset=utf-8;base64,QUJD",
        "data:IMAGE/SVG+XML;base64,QUJD",
        "data:image/bmp;base64,QUJD",
        "data:image/x-icon;base64,QUJD",
        "data:text/plain;base64,QUJD",
    ],
)
def test_non_whitelisted_data_urls_yield_no_block(data_url: str) -> None:
    assert image_block_from_data_url(data_url) is None


def test_remote_url_is_judged_by_extension() -> None:
    assert image_block_from_data_url("https://example.com/a.PNG?x=1") == {
        "type": "image",
        "source": {"type": "url", "url": "https://example.com/a.PNG?x=1"},
    }
    assert image_block_from_data_url("https://example.com/logo.svg") is None
    assert image_block_from_data_url("https://example.com/Logo.SVG?v=2") is None
    assert image_block_from_data_url("https://example.com/no-extension") is None


def test_normalize_helpers() -> None:
    assert normalize_media_type(" Image/JPEG; q=1 ") == "image/jpeg"
    assert is_model_image_media_type("image/gif;charset=utf-8")
    assert not is_model_image_media_type("image/svg+xml")
    assert not is_model_image_media_type(None)


# ---------------------------------------------------------------------------
# _build_messages：用户附件
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("filename", ["logo.svg", "Logo.SVG", "icon.Svg"])
def test_svg_attachment_degrades_to_text_note(tmp_path: Path, filename: str) -> None:
    svg = _write_svg(tmp_path / filename)
    att = ImageAttachment(path=svg, name=filename, mime_type="image/svg+xml")
    msgs = _build_messages(None, "看看这个图标", [att])
    blocks = msgs[-1].content
    assert [b["type"] for b in blocks] == ["text", "text"]
    assert all(b.get("type") != "image" for b in blocks)
    assert svg in blocks[1]["text"]
    assert VIEW_IMAGE_SVG_HINT in blocks[1]["text"]


def test_svg_detected_by_charset_mime_even_with_odd_name(tmp_path: Path) -> None:
    svg = _write_svg(tmp_path / "vector.svg")
    att = ImageAttachment(path=svg, name="vector", mime_type="Image/SVG+XML; charset=utf-8")
    blocks = _build_messages(None, "x", [att])[-1].content
    assert [b["type"] for b in blocks] == ["text", "text"]


def test_svg_history_attachment_does_not_abort(tmp_path: Path) -> None:
    """历史里已经作为 imageAttachments 落库的 svg：降级为文本，不再触发 422 重新附图。"""
    svg = _write_svg(tmp_path / "old.svg")
    att = ImageAttachment(path=svg, name="old.svg", mime_type="image/svg+xml")
    msgs = _build_messages(
        [HistoryItem(role="human", content="旧问题", image_attachments=[att]), HistoryItem(role="ai", content="答")],
        "继续",
        supports_vision=True,
    )
    assert [b["type"] for b in msgs[0].content] == ["text", "text"]


def test_svg_and_png_mixed_keep_order(tmp_path: Path) -> None:
    png = _write_raster(tmp_path / "a.PNG", "PNG")
    svg = _write_svg(tmp_path / "b.svg")
    atts = [
        ImageAttachment(path=png, name="a.PNG", mime_type="image/png"),
        ImageAttachment(path=svg, name="b.svg", mime_type="image/svg+xml"),
    ]
    blocks = _build_messages(None, "两张", atts)[-1].content
    assert [b["type"] for b in blocks] == ["text", "image", "text"]
    assert blocks[1]["source"]["media_type"] in MODEL_IMAGE_MEDIA_TYPES


def test_bmp_attachment_is_converted_to_jpeg(tmp_path: Path) -> None:
    bmp = _write_raster(tmp_path / "shot.BMP", "BMP")
    att = ImageAttachment(path=bmp, name="shot.BMP", mime_type="image/bmp")
    blocks = _build_messages(None, "bmp", [att])[-1].content
    assert [b["type"] for b in blocks] == ["text", "image"]
    assert blocks[1]["source"]["media_type"] == "image/jpeg"


def test_bmp_conversion_failure_is_blocked_not_relabelled(tmp_path: Path) -> None:
    """解码失败走兜底保留 image/bmp：block 层拦下降级为文本，绝不硬改成 jpeg。"""
    bmp = tmp_path / "broken.bmp"
    bmp.write_bytes(b"BM-not-really-a-bitmap")
    att = ImageAttachment(path=str(bmp), name="broken.bmp", mime_type="image/bmp")
    blocks = _build_messages(None, "坏 bmp", [att])[-1].content
    assert [b["type"] for b in blocks] == ["text", "text"]
    assert "broken.bmp" in blocks[1]["text"]


def test_bmp_without_pil_is_blocked(tmp_path: Path) -> None:
    bmp = _write_raster(tmp_path / "nopil.bmp", "BMP")
    att = ImageAttachment(path=bmp, name="nopil.bmp", mime_type="image/bmp")
    with mock.patch.dict("sys.modules", {"PIL": None}):
        data_url = image_payload_store.resolve_image_data_url(att)
    assert data_url is not None and data_url.startswith("data:image/bmp;base64,")
    assert image_block_from_data_url(data_url) is None


# ---------------------------------------------------------------------------
# inject_images：工具结果 / 截图回流
# ---------------------------------------------------------------------------


def test_injection_degrades_svg_to_text(tmp_path: Path) -> None:
    png = _write_raster(tmp_path / "ok.png", "PNG")
    svg = _write_svg(tmp_path / "Chart.SVG")
    result = inject_images([png, svg])
    assert [item.status for item in result.items] == ["injected", STATUS_VECTOR_TEXT]
    message = build_injection_message(result, source="截图")
    assert message is not None
    image_blocks = [b for b in message.content if b.get("type") == "image"]
    assert len(image_blocks) == 1
    assert VIEW_IMAGE_SVG_HINT in message.content[0]["text"]


def test_injection_blocks_non_whitelisted_encoding(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bmp = _write_raster(tmp_path / "x.bmp", "BMP")
    monkeypatch.setattr(image_injection, "resolve_image_data_url", lambda *_a, **_k: "data:image/bmp;base64,QUJD")
    result = inject_images([bmp])
    assert [item.status for item in result.items] == [STATUS_UNSUPPORTED_FORMAT]
    message = build_injection_message(result, source="截图")  # 0 张成功：只有文字说明，没有图片块
    assert [block["type"] for block in message.content] == ["text"] and bmp in message.content[0]["text"]


# ---------------------------------------------------------------------------
# view_image / analyze_image
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("filename", ["a.svg", "B.SVG"])
async def test_view_image_returns_svg_hint(tmp_path: Path, filename: str) -> None:
    svg = _write_svg(tmp_path / filename)
    output = await view_image.ainvoke({"paths": [svg]})
    assert output.startswith("Error")
    assert f"{svg}：{VIEW_IMAGE_SVG_HINT}" in output


@pytest.mark.parametrize("filename", ["a.svg", "A.SVG"])
def test_analyze_image_reader_rejects_svg(tmp_path: Path, filename: str) -> None:
    svg = _write_svg(tmp_path / filename)
    result = image_analysis._read_image_file(svg)
    assert isinstance(result, str)
    assert VIEW_IMAGE_SVG_HINT in result


def test_analyze_image_reader_converts_bmp_to_png(tmp_path: Path) -> None:
    bmp = _write_raster(tmp_path / "c.bmp", "BMP")
    result = image_analysis._read_image_file(bmp)
    assert not isinstance(result, str)
    raw, mime = result
    assert mime == "image/png"
    assert raw.startswith(b"\x89PNG")


def test_analyze_image_reader_keeps_whitelisted_mime(tmp_path: Path) -> None:
    jpg = _write_raster(tmp_path / "d.JPG", "JPEG")
    result = image_analysis._read_image_file(jpg)
    assert not isinstance(result, str)
    assert result[1] == "image/jpeg"
