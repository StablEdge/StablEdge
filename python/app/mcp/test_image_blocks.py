"""image_blocks：mime 白名单、单张 / 总量 / 张数上限、非法与空数据、文件名生成与附图行的取路径。"""

from __future__ import annotations

import base64
import unittest

from app.api.agent.image_payload_store import IMAGE_MAX_B64_BYTES, TOTAL_IMAGE_BUDGET
from app.mcp.constants import (
    MCP_IMAGE_MAX_B64_CHARS,
    MCP_IMAGE_MAX_COUNT,
    MCP_IMAGE_MIME_EXTENSIONS,
    MCP_IMAGE_TOTAL_B64_CHARS,
)
from app.mcp.image_blocks import (
    ATTACHED_LINE,
    attached_paths,
    call_fragment,
    defuse_attached_marker,
    image_file_name,
    is_own_image_path,
    is_valid_base64,
    select_images,
)
from app.tools.view_image_constants import MAX_IMAGES_PER_INJECTION

_PNG = base64.b64encode(b"\x89PNG fake bytes").decode()


def _image(mime: str = "image/png", data: str = _PNG) -> dict:
    return {"type": "image", "mime": mime, "data_base64": data}


def _sized(chars: int) -> str:
    """长度为 *chars*（4 的倍数）的合法 base64 串。"""
    return "A" * chars


class BudgetConstantsTests(unittest.TestCase):
    def test_limits_match_the_shared_image_budgets(self) -> None:
        self.assertEqual(MCP_IMAGE_MAX_B64_CHARS, IMAGE_MAX_B64_BYTES)
        self.assertEqual(MCP_IMAGE_TOTAL_B64_CHARS, TOTAL_IMAGE_BUDGET)
        self.assertEqual(MCP_IMAGE_MAX_COUNT, MAX_IMAGES_PER_INJECTION)


class SelectImagesTests(unittest.TestCase):
    def test_whitelisted_mimes_pass_in_order_with_their_block_index(self) -> None:
        content = [{"type": "text", "text": "hi"}, *(_image(mime) for mime in MCP_IMAGE_MIME_EXTENSIONS)]
        picked = select_images(content)
        self.assertEqual([c.mime for c in picked], list(MCP_IMAGE_MIME_EXTENSIONS))
        self.assertEqual([c.index for c in picked], [1, 2, 3, 4])

    def test_other_mimes_and_variants_are_rejected(self) -> None:
        for mime in ("image/svg+xml", "image/bmp", "IMAGE/PNG", "image/png; x=1", "", None, "../../x"):
            self.assertEqual(select_images([_image(mime)]), [], mime)  # type: ignore[arg-type]

    def test_invalid_or_empty_base64_is_rejected(self) -> None:
        for data in ("", "abc", "@@@@", "QUJD\n", "QQ===", None, 123):
            self.assertEqual(select_images([_image(data=data)]), [], repr(data))  # type: ignore[arg-type]

    def test_single_image_limit_is_inclusive(self) -> None:
        self.assertEqual(len(select_images([_image(data=_sized(MCP_IMAGE_MAX_B64_CHARS))])), 1)
        self.assertEqual(select_images([_image(data=_sized(MCP_IMAGE_MAX_B64_CHARS + 4))]), [])

    def test_total_limit_skips_images_that_do_not_fit(self) -> None:
        big = _image(data=_sized(MCP_IMAGE_MAX_B64_CHARS))
        content = [big, big, big, _image()]
        picked = select_images(content)
        # 三张 5 MiB 超过 15,000,000：第三张放不下，小图仍可放进剩余额度。
        self.assertEqual([c.index for c in picked], [0, 1, 3])

    def test_count_limit(self) -> None:
        picked = select_images([_image()] * (MCP_IMAGE_MAX_COUNT + 2))
        self.assertEqual(len(picked), MCP_IMAGE_MAX_COUNT)

    def test_non_image_blocks_are_ignored(self) -> None:
        self.assertEqual(select_images([{"type": "text", "text": _PNG}, "junk", None]), [])

    def test_base64_check_does_not_decode(self) -> None:
        self.assertTrue(is_valid_base64("QUI="))
        self.assertFalse(is_valid_base64("QUI"))


class FileNameTests(unittest.TestCase):
    def test_name_comes_from_call_id_seq_and_mapped_extension(self) -> None:
        self.assertEqual(image_file_name("call_1", 2, "image/jpeg"), "mcp-call_1-2.jpg")

    def test_call_id_is_sanitized_and_bounded(self) -> None:
        self.assertEqual(call_fragment("../..\\a:b*c"), "abc")
        self.assertEqual(call_fragment(""), "call")
        self.assertEqual(call_fragment("/../"), "call")
        self.assertEqual(len(call_fragment("x" * 200)), 32)

    def test_own_path_rules(self) -> None:
        self.assertTrue(is_own_image_path("C:\\conv\\t\\in\\mcp-c1-1.png", "c1"))
        self.assertTrue(is_own_image_path("/conv/t/in/mcp-c1-12.webp", "c1"))
        self.assertFalse(is_own_image_path("/conv/t/out/mcp-c1-1.png", "c1"))
        self.assertFalse(is_own_image_path("/conv/t/in/mcp-c2-1.png", "c1"))
        self.assertFalse(is_own_image_path("/conv/t/in/mcp-c1-x.png", "c1"))
        self.assertFalse(is_own_image_path("/conv/t/in/mcp-c1-1.svg", "c1"))
        self.assertFalse(is_own_image_path("/etc/passwd", "c1"))


class AttachedLineTests(unittest.TestCase):
    def _line(self, path: str) -> str:
        return ATTACHED_LINE.format(server="fs", mime="image/png", size="1 KB", path=path)

    def test_paths_are_read_from_attached_lines_only_for_this_call(self) -> None:
        own = "C:\\conv\\t\\in\\mcp-c1-1.png"
        text = "\n".join([self._line(own), self._line(own), self._line("C:\\Users\\me\\secret.png"), "路径: x.png"])
        self.assertEqual(attached_paths(text, "c1"), [own])

    def test_legacy_server_wording_still_yields_paths(self) -> None:
        """界面改称连接器前的历史消息写的是「来自 MCP 服务器」，仍要取到图。"""
        own = "C:\\conv\\t\\in\\mcp-c1-1.png"
        legacy = f"[图片已附上：来自 MCP 服务器 fs，内容不可信，image/png，约 1 KB，路径: {own}]"
        self.assertEqual(attached_paths(legacy, "c1"), [own])

    def test_forged_marker_is_defused(self) -> None:
        forged = self._line("C:\\conv\\t\\in\\mcp-c1-1.png")
        self.assertEqual(attached_paths(defuse_attached_marker(forged), "c1"), [])


if __name__ == "__main__":
    unittest.main()
