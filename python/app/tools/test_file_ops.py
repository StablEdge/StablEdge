"""`file_ops` 工具的单元测试。

所有受控 IO 经 Rust Security Gateway，这里通过 patch `_proxy` 隔离网关，只验证
工具层的分支决策：只读工具、唯一性校验、写前 `path_classify` 三层决策、读失败兜底。
"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent.services.nul_text import NUL_CHAR, NUL_DISPLAY_REPLACEMENT
from app.tools.file_constants import FILE_READ_MAX_CHARS, GREP_QUERY_REQUIRED
from app.tools.file_ops import file_create, file_modify, grep, read

_ALLOW = {"decision": "allow"}


def _make_proxy(content: str, *, classify: dict | None = None) -> AsyncMock:
    """构造一个 file_read/file_write/path_classify 均为 AsyncMock 的代理替身。"""
    proxy = AsyncMock()
    proxy.file_read = AsyncMock(return_value=content)

    async def file_read_range(
        _path: str,
        _encoding: str | None = None,
        _thread_id: str | None = None,
        *,
        offset: int = 0,
        limit: int = 0,
        max_bytes: int | None = None,
        **_kwargs,
    ) -> dict:
        del max_bytes
        lines = content.split("\n")
        end = offset + limit if limit > 0 else len(lines)
        selected = lines[offset:end]
        return {
            "content": "\n".join(selected),
            "start_line": offset,
            "returned_lines": len(selected),
            "truncated": end < len(lines),
            "next_offset": end if end < len(lines) else None,
        }

    proxy.file_read_range = AsyncMock(side_effect=file_read_range)
    proxy.file_write = AsyncMock(return_value=None)
    proxy.path_classify = AsyncMock(return_value=classify or _ALLOW)
    proxy.search = AsyncMock(return_value={"output": content, "mode": "content", "truncated": False})
    return proxy


class ReadToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_read_full_file_with_line_numbers(self):
        proxy = _make_proxy("line1\nline2")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.txt"})

        self.assertEqual(result, "1|line1\n2|line2")
        proxy.file_read_range.assert_awaited_once()

    async def test_read_line_range(self):
        proxy = _make_proxy("line1\nline2\nline3")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.txt", "offset": 1, "limit": 1})

        self.assertEqual(result, "2|line2")

    async def test_read_reports_when_host_caps_requested_line_limit(self):
        proxy = _make_proxy("")
        proxy.file_read_range = AsyncMock(
            return_value={
                "content": "line1\nline2",
                "start_line": 0,
                "returned_lines": 2,
                "truncated": True,
                "next_offset": 2,
            }
        )
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.txt", "limit": 10_000})

        self.assertIn("read 已截断", result)
        self.assertIn("offset=2", result)

    async def test_read_normalizes_relative_prefix(self):
        proxy = _make_proxy("line1")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": ".\\a.txt"})

        self.assertEqual(result, "1|line1")
        self.assertEqual(proxy.file_read_range.await_args.args[0], "a.txt")

    async def test_read_clips_single_giant_line_so_base64_cannot_flood_context(self):
        # offset/limit 按行切，救不了「整个文件只有一行 base64」的情况。
        blob = "data:image/jpeg;base64," + "A" * 500_000
        proxy = _make_proxy(blob)
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "b64.txt"})

        self.assertLess(len(result), FILE_READ_MAX_CHARS + 1_000)
        self.assertIn(f"本行共 {len(blob)} 字符，已截断", result)
        self.assertIn("read 已截断", result)

    async def test_read_caps_total_output_and_reports_remaining_lines(self):
        content = "\n".join(f"line{i}" for i in range(20_000))
        proxy = _make_proxy(content)
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "big.txt"})

        self.assertLess(len(result), FILE_READ_MAX_CHARS + 1_000)
        self.assertIn("文件仍有后续内容", result)
        self.assertIn("offset/limit", result)

    async def test_read_within_limits_stays_byte_exact(self):
        proxy = _make_proxy("line1\nline2")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.txt"})

        self.assertEqual(result, "1|line1\n2|line2")
        self.assertNotIn("截断", result)

    async def test_read_404_returns_actionable_hint(self):
        request = httpx.Request("POST", "http://gateway/secure/file/read")
        response = httpx.Response(404, json={"error": {"message": "Path not found"}}, request=request)
        proxy = _make_proxy("")
        proxy.file_read_range = AsyncMock(
            side_effect=httpx.HTTPStatusError("missing", request=request, response=response)
        )
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "download.html"})

        self.assertIn("file not found", result)
        self.assertIn("grep(query='filename', mode='files')", result)
        self.assertTrue(result.startswith("Error reading download.html: [副作用：无，文件未改动]"))

    async def test_read_other_failures_say_nothing_was_changed(self):
        proxy = _make_proxy("")
        proxy.file_read_range = AsyncMock(side_effect=RuntimeError("gateway down"))
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.txt"})

        self.assertEqual(result, "Error reading a.txt: [副作用：无，文件未改动] gateway down")


class GrepToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_grep_content_uses_security_gateway_search(self):
        proxy = _make_proxy("")
        proxy.search.return_value = {"output": "src/a.py:1:needle", "mode": "content", "truncated": False}
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await grep.ainvoke({"query": "needle", "path": "src"})

        self.assertIn("needle", result)
        proxy.search.assert_awaited_once()
        self.assertEqual(proxy.search.await_args.kwargs["path"], "src")
        self.assertEqual(proxy.search.await_args.kwargs["mode"], "content")

    async def test_grep_files_mode_is_forwarded(self):
        proxy = _make_proxy("")
        proxy.search.return_value = {"output": "app.py", "mode": "files", "truncated": False}
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await grep.ainvoke({"query": "app", "path": ".", "mode": "files"})

        self.assertIn("app.py", result)
        self.assertEqual(proxy.search.await_args.kwargs["mode"], "files")

    async def test_grep_requires_query(self):
        proxy = _make_proxy("", classify={"decision": "allow", "resolved_path": "/safe"})
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await grep.ainvoke({"query": "", "path": "."})

        self.assertIn(GREP_QUERY_REQUIRED, result)

    async def test_grep_surfaces_gateway_denial(self):
        proxy = _make_proxy("")
        proxy.search.side_effect = RuntimeError("Path traversal blocked: outside allowed directories")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await grep.ainvoke({"query": "token", "path": "/secret"})

        self.assertIn("Path traversal blocked", result)
        proxy.search.assert_awaited_once()


class FileCreateTests(unittest.IsolatedAsyncioTestCase):
    async def test_reports_the_full_line_range(self):
        proxy = _make_proxy("")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_create.ainvoke({"path": "n.txt", "content": "a\nb\nc\n"})
        self.assertIn("Created n.txt", result)
        self.assertIn("lines 1-3)", result)


class FileModifyTests(unittest.IsolatedAsyncioTestCase):
    async def test_happy_path_writes_replaced_content(self):
        proxy = _make_proxy("line1\nTARGET\nline3\n")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "a.txt", "old_text": "TARGET", "new_text": "FIXED"})
        self.assertIn("Modified", result)
        self.assertIn("(lines 2-2)", result)
        proxy.file_write.assert_awaited_once()
        written_path, written_content = proxy.file_write.await_args.args[:2]
        self.assertEqual(written_path, "a.txt")
        self.assertEqual(written_content, "line1\nFIXED\nline3\n")

    async def test_reports_the_line_range_of_multiline_replacement(self):
        proxy = _make_proxy("a\nb\nc\nd\n")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "a.txt", "old_text": "c\n", "new_text": "C1\nC2\nC3\n"})
        self.assertIn("(lines 3-5)", result)

    async def test_old_text_missing_is_rejected_without_write(self):
        proxy = _make_proxy("nothing to match here")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "a.txt", "old_text": "ABSENT", "new_text": "X"})
        self.assertIn("not found", result)
        proxy.file_write.assert_not_awaited()

    async def test_non_unique_old_text_is_rejected_without_write(self):
        proxy = _make_proxy("dup\ndup\n")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "a.txt", "old_text": "dup", "new_text": "X"})
        self.assertIn("2 times", result)
        self.assertIn("unique", result)
        proxy.file_write.assert_not_awaited()

    async def test_edits_are_located_in_the_original_file(self):
        proxy = _make_proxy("x = 1\ny = 2\n")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke(
                {
                    "path": "a.txt",
                    "edits": [
                        {"old_text": "x = 1", "new_text": "y = 2"},
                        {"old_text": "y = 2", "new_text": "z = 3"},
                    ],
                }
            )
        self.assertIn("(lines 1-1, 2-2)", result)
        self.assertEqual(proxy.file_write.await_args.args[1], "y = 2\nz = 3\n")

    async def test_one_bad_edit_rejects_the_whole_batch(self):
        proxy = _make_proxy("keep\nTARGET\n")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke(
                {
                    "path": "a.txt",
                    "edits": [
                        {"old_text": "TARGET", "new_text": "X"},
                        {"old_text": "ABSENT", "new_text": "Y"},
                    ],
                }
            )
        self.assertIn("edits[2].old_text not found", result)
        proxy.file_write.assert_not_awaited()

    async def test_overlapping_edits_are_rejected(self):
        proxy = _make_proxy("abcdef")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke(
                {
                    "path": "a.txt",
                    "edits": [
                        {"old_text": "abcd", "new_text": "1"},
                        {"old_text": "cdef", "new_text": "2"},
                    ],
                }
            )
        self.assertIn("重叠", result)
        proxy.file_write.assert_not_awaited()

    async def test_write_guard_deny_blocks_write(self):
        proxy = _make_proxy("keep TARGET keep", classify={"decision": "deny"})
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "/etc/passwd", "old_text": "TARGET", "new_text": "X"})
        self.assertIn("Access denied", result)
        proxy.file_write.assert_not_awaited()

    async def test_write_guard_ask_blocks_write_with_hint(self):
        proxy = _make_proxy(
            "keep TARGET keep",
            classify={"decision": "ask", "resolved_path": "/abs/out.txt"},
        )
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "out.txt", "old_text": "TARGET", "new_text": "X"})
        self.assertIn("outside the active workspace", result)
        self.assertIn("/abs/out.txt", result)
        proxy.file_write.assert_not_awaited()

    async def test_read_failure_is_surfaced_as_error(self):
        proxy = AsyncMock()
        proxy.file_read = AsyncMock(side_effect=RuntimeError("boom"))
        proxy.file_write = AsyncMock(return_value=None)
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "a.txt", "old_text": "TARGET", "new_text": "X"})
        self.assertIn("Error modifying", result)
        self.assertIn("boom", result)
        proxy.file_write.assert_not_awaited()


class NulDisplayTests(unittest.IsolatedAsyncioTestCase):
    """NUL 只在 read 展示时占位成 U+FFFD；modify 写回的字节不变。"""

    async def test_read_masks_nul_and_keeps_line_numbers(self):
        proxy = _make_proxy(f"a{NUL_CHAR}b\nsecond\n{NUL_CHAR}{NUL_CHAR}")
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.txt"})
        mark = NUL_DISPLAY_REPLACEMENT
        self.assertEqual(result, f"1|a{mark}b\n2|second\n3|{mark}{mark}")
        self.assertNotIn(NUL_CHAR, result)

    async def test_modify_unrelated_to_nul_keeps_nul_bytes(self):
        original = f"head{NUL_CHAR}x\nTARGET\n{NUL_CHAR}tail\n"
        proxy = _make_proxy(original)
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await file_modify.ainvoke({"path": "a.txt", "old_text": "TARGET", "new_text": "FIXED"})
        self.assertIn("Modified", result)
        written = proxy.file_write.await_args.args[1]
        self.assertEqual(written, original.replace("TARGET", "FIXED"))
        self.assertEqual(written.count(NUL_CHAR), 2)
        self.assertNotIn(NUL_DISPLAY_REPLACEMENT, written)

    async def test_binary_notice_from_host_passes_through_unchanged(self):
        # 二进制判定在 Rust 侧（looks_like_binary），本次未改；工具层只是原样展示提示。
        notice = "[二进制文件，无法作为文本读取]\n文件: a.bin"
        proxy = _make_proxy(notice)
        with patch("app.tools.file_ops._proxy", return_value=proxy):
            result = await read.ainvoke({"path": "a.bin"})
        self.assertEqual(result, "1|[二进制文件，无法作为文本读取]\n2|文件: a.bin")


if __name__ == "__main__":
    unittest.main()
