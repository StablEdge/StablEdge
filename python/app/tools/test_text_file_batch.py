"""text_file 批量读与写入失败回执的副作用状态。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.tools.file_constants import FILE_READ_BATCH_MAX_CHARS, FILE_READ_BATCH_MAX_FILES
from app.tools.file_ops import text_file
from app.tools.tool_effects import EFFECT_NONE, EFFECT_UNKNOWN, classify_effect, file_effect_error
from app.tools.tool_errors import ToolArgumentError

_STATE_NONE = "[副作用：无，文件未改动]"
_STATE_UNKNOWN = "[副作用：未知"


def _range(content: str) -> dict:
    return {"content": content, "start_line": 0, "returned_lines": 1, "truncated": False, "next_offset": None}


def _proxy_reading(contents: dict[str, str | Exception]) -> AsyncMock:
    async def _read_range(path: str, **_kwargs: object) -> dict:
        value = contents[path]
        if isinstance(value, Exception):
            raise value
        return _range(value)

    proxy = AsyncMock()
    proxy.file_read_range = AsyncMock(side_effect=_read_range)
    return proxy


@pytest.mark.asyncio
async def test_batch_read_keeps_request_order_with_headers() -> None:
    proxy = _proxy_reading({"a.py": "alpha", "b.py": "beta"})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke({"action": "read", "files": [{"path": "b.py"}, {"path": "a.py", "offset": 3}]})
    assert result == "=== b.py ===\n1|beta\n\n=== a.py ===\n1|alpha"
    offsets = {call.args[0]: call.kwargs["offset"] for call in proxy.file_read_range.await_args_list}
    assert offsets == {"b.py": 0, "a.py": 3}


@pytest.mark.asyncio
async def test_batch_read_splits_the_single_read_budget() -> None:
    proxy = _proxy_reading({"a.py": "x", "b.py": "y", "c.py": "z", "d.py": "w"})
    files = [{"path": name} for name in ("a.py", "b.py", "c.py", "d.py")]
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        await text_file.ainvoke({"action": "read", "files": files})
    budgets = {call.kwargs["max_bytes"] for call in proxy.file_read_range.await_args_list}
    assert budgets == {FILE_READ_BATCH_MAX_CHARS // 4}


@pytest.mark.asyncio
async def test_one_failed_file_does_not_fail_the_batch() -> None:
    proxy = _proxy_reading({"a.py": "alpha", "gone.py": RuntimeError("boom")})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke({"action": "read", "files": [{"path": "a.py"}, {"path": "gone.py"}]})
    assert not result.startswith("Error")
    assert "1|alpha" in result and "=== gone.py ===\nError reading gone.py: [副作用：无，文件未改动] boom" in result


@pytest.mark.asyncio
async def test_all_failed_batch_starts_with_error() -> None:
    proxy = _proxy_reading({"a.py": RuntimeError("x"), "b.py": RuntimeError("y")})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke({"action": "read", "files": [{"path": "a.py"}, {"path": "b.py"}]})
    assert result.startswith("Error: 批量读取的 2 个文件全部失败。")


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"path": "a.py", "files": [{"path": "b.py"}]},
        {"files": [{"path": "a.py"}], "offset": 2},
        {"files": []},
        {"files": [{"path": f"{index}.py"} for index in range(FILE_READ_BATCH_MAX_FILES + 1)]},
        {"files": [{"path": "a.py", "content": "x"}]},
    ],
)
@pytest.mark.asyncio
async def test_batch_read_argument_errors(args: dict) -> None:
    proxy = AsyncMock()
    with patch("app.tools.file_ops._proxy", return_value=proxy), pytest.raises(ToolArgumentError):
        await text_file.ainvoke({"action": "read", **args})
    proxy.file_read_range.assert_not_called()


def test_effect_state_goes_before_the_reason() -> None:
    assert file_effect_error(EFFECT_NONE, "Error modifying a.txt: boom") == f"Error modifying a.txt: {_STATE_NONE} boom"
    assert file_effect_error(EFFECT_NONE, "Error: old_text not found") == f"Error: {_STATE_NONE} old_text not found"
    assert (
        file_effect_error(EFFECT_NONE, "Access denied for path: a") == f"Error: {_STATE_NONE} Access denied for path: a"
    )


def test_effect_classification() -> None:
    request = httpx.Request("POST", "http://127.0.0.1/secure/file/write")
    assert classify_effect(httpx.ConnectError("down", request=request)) == EFFECT_NONE
    rejected = httpx.HTTPStatusError("denied", request=request, response=httpx.Response(403, request=request))
    assert classify_effect(rejected) == EFFECT_NONE
    failed = httpx.HTTPStatusError("bad", request=request, response=httpx.Response(500, request=request))
    assert classify_effect(failed) == EFFECT_UNKNOWN
    assert classify_effect(httpx.ReadTimeout("slow", request=request)) == EFFECT_UNKNOWN


@pytest.mark.asyncio
async def test_modify_mismatch_reports_no_side_effect() -> None:
    proxy = AsyncMock()
    proxy.file_read = AsyncMock(return_value="content")
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke({"action": "modify", "path": "a.txt", "old_text": "nope", "new_text": "x"})
    assert result.startswith(f"Error: {_STATE_NONE} old_text not found")
    proxy.file_write.assert_not_called()


@pytest.mark.asyncio
async def test_write_timeout_reports_unknown_side_effect() -> None:
    request = httpx.Request("POST", "http://127.0.0.1/secure/file/write")
    proxy = AsyncMock()
    proxy.path_classify = AsyncMock(return_value={"decision": "allow"})
    proxy.file_write = AsyncMock(side_effect=httpx.ReadTimeout("slow", request=request))
    with (
        patch("app.tools.file_ops._proxy", return_value=proxy),
        patch("app.tools.file_ops.asyncio.sleep", new=AsyncMock()),
    ):
        result = await text_file.ainvoke({"action": "create", "path": "n.txt", "content": "x"})
    assert result.startswith(f"Error creating n.txt: {_STATE_UNKNOWN}")


@pytest.mark.asyncio
async def test_denied_write_path_is_a_failed_call_without_side_effect() -> None:
    proxy = AsyncMock()
    proxy.path_classify = AsyncMock(return_value={"decision": "deny"})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke({"action": "create", "path": "n.txt", "content": "x"})
    assert result.startswith(f"Error: {_STATE_NONE} Access denied")
    proxy.file_write.assert_not_called()
