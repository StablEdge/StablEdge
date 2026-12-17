"""File operation tools — all I/O goes through Rust Security Gateway.

Path resolution (relative -> absolute) is handled by Rust's
FileSecurityGuard.validate_path(). Relative paths resolve against the active
workspace (project mode) or the projects home (global mode); edits target the
source file in place. Absolute paths are used as-is (subject to scope checks).
"""

import asyncio
import logging
import threading
from typing import Any

import httpx

from app.agent.services.nul_text import mask_nul
from app.config import config
from app.primitives.tools import StructuredTool, tool
from app.runtime.context import fs_scope_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.file_constants import (
    FILE_CREATE_SOFT_LIMIT_CHARS,
    FILE_READ_MAX_CHARS,
    GREP_DEFAULT_CONTEXT,
    GREP_DEFAULT_LIMIT,
    GREP_DEFAULT_PATH,
    GREP_MODE_CONTENT,
    GREP_QUERY_REQUIRED,
)
from app.tools.read_render import render_read_output
from app.tools.rule_proposal_constants import RULE_PROPOSAL_BYPASS_ERROR, RULE_PROPOSAL_PROTECTED_FILE_NAMES
from app.tools.text_file_args import parse_text_file_request
from app.tools.text_file_batch import read_batch
from app.tools.text_file_description import TEXT_FILE_TOOL_DESCRIPTION
from app.tools.text_file_schema import TEXT_FILE_REQUEST, TextFileCreate, TextFileRead, TextFileSearch
from app.tools.tool_effects import EFFECT_NONE, EffectState, classify_effect, file_effect_error

logger = logging.getLogger(__name__)

_TRANSIENT_STATUS_CODES = frozenset({500, 502, 503, 504})
_MAX_RETRIES = 3


def _is_transient(exc: Exception) -> bool:
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code in _TRANSIENT_STATUS_CODES
    if isinstance(exc, httpx.ConnectError | httpx.TimeoutException):
        return True
    msg = str(exc)
    return any(f"'{c}" in msg or f"{c} " in msg for c in _TRANSIENT_STATUS_CODES)


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _line_range(before: str, written: str) -> str:
    """`written` 落在文件中的 1 起算行号范围（`before` 为其前面的全部内容）。

    前端工具卡据此展示行号、跳转编辑器，格式变动需同步 `toolFileEdits.ts`。
    """
    start, end = _line_span(before.count("\n"), written)
    return f"lines {start}-{end}"


def _line_span(lines_before: int, written: str) -> tuple[int, int]:
    start = lines_before + 1
    return start, start + max(len(written.splitlines()), 1) - 1


def _normalize_relative_prefix(path: str) -> str:
    normalized = path.strip()
    while normalized.startswith("./") or normalized.startswith(".\\"):
        normalized = normalized[2:]
    return normalized or "."


def _read_not_found_message(path: str) -> str:
    return (
        f"Error reading {path}: file not found after workspace-relative resolution. "
        "Use grep(query='filename', mode='files') to locate the file first, "
        "or retry read with the exact relative/absolute path."
    )


async def _path_write_guard(path: str, tid: str | None) -> str | None:
    """写前路径三层决策预检；返回非 None 表示应中止并作为工具错误消息。"""
    try:
        result = await _proxy().path_classify(path, thread_id=tid)
    except Exception as e:
        logger.warning("path_classify failed path_len=%d: %s", len(path), e)
        return None
    decision = result.get("decision", "allow")
    if decision == "deny":
        return file_effect_error(EFFECT_NONE, f"Access denied for path: {path}")
    if decision == "ask":
        resolved = result.get("resolved_path", path)
        return file_effect_error(
            EFFECT_NONE,
            f"Path is outside the active workspace (resolved: {resolved}). "
            "Open the folder as a workspace in the app, or switch to global mode.",
        )
    return None


def _is_skill_file(path: str) -> bool:
    """Check if the written path is a SKILL.md inside skills_dir/user/."""
    if not path.endswith("SKILL.md"):
        return False
    skills_dir = config.skills_dir
    if not skills_dir:
        return False
    norm = path.replace("\\", "/").lower()
    base = skills_dir.replace("\\", "/").lower().rstrip("/") + "/user/"
    return base in norm


def _rule_proposal_bypass(path: str) -> str | None:
    file_name = path.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
    if file_name.casefold() in RULE_PROPOSAL_PROTECTED_FILE_NAMES:
        return file_effect_error(
            EFFECT_NONE,
            f"{RULE_PROPOSAL_BYPASS_ERROR}: 项目 Agent 指令文件只能通过 rule_proposal 工具修改；"
            "支持成员根或嵌套目录的 AGENTS.md / AGENTS.override.md 相对目标",
        )
    return None


def _reload_skills_if_needed(path: str) -> None:
    if _is_skill_file(path):
        try:
            from app.skills.shared_async import request_shared_reload

            request_shared_reload()
            logger.info("Requested skill registry reload after writing path_len=%d", len(path))
        except Exception:
            logger.warning("Failed to auto-reload skills after writing path_len=%d", len(path), exc_info=True)


_pending_agent_outputs: list[dict[str, object]] = []
_outputs_lock = threading.Lock()


def drain_agent_outputs(stream_id: str | None = None) -> list[dict[str, object]]:
    """Drain records for one stream; no argument preserves legacy drain-all."""
    with _outputs_lock:
        if stream_id is None:
            items = list(_pending_agent_outputs)
            _pending_agent_outputs.clear()
            return items
        items = [
            item for item in _pending_agent_outputs if not item.get("stream_id") or item.get("stream_id") == stream_id
        ]
        _pending_agent_outputs[:] = [
            item for item in _pending_agent_outputs if item.get("stream_id") and item.get("stream_id") != stream_id
        ]
    return items


def _append_agent_output(output: dict[str, object]) -> None:
    with _outputs_lock:
        _pending_agent_outputs.append(output)


def append_agent_output(output: dict[str, object]) -> None:
    """Queue a user-visible artifact for the current stream.

    The preferred path is explicit: agents call ``artifact_report`` when a file
    is a real deliverable. Low-level file writes should not infer UI cards from
    storage location.
    """
    _append_agent_output(output)


@tool
async def file_create(path: str, content: str) -> str:
    """The **only correct tool** for creating new files (any text format: code/md/json/csv/html/txt, etc.).

    path is absolute or workspace-relative; the file is written directly there (never to a temp/staging directory).
    Never write text files with shell_execute instead: only this tool goes through pre-write approval and output registration.
    shell_execute is for binary files only (xlsx/docx/images, etc.)."""
    if denied := _rule_proposal_bypass(path):
        return denied
    proxy = _proxy()
    tid = fs_scope_thread_id()
    if len(content) > FILE_CREATE_SOFT_LIMIT_CHARS:
        logger.warning(
            "file_create oversized single write content_len=%d soft_limit=%d "
            "thread=%s path_len=%d (model should use skeleton + file_modify chunks)",
            len(content),
            FILE_CREATE_SOFT_LIMIT_CHARS,
            tid,
            len(path),
        )
    last_err: Exception | None = None
    guard_msg = await _path_write_guard(path, tid)
    if guard_msg:
        return guard_msg
    for attempt in range(_MAX_RETRIES):
        try:
            await proxy.file_write(path, content, thread_id=tid)
            _reload_skills_if_needed(path)
            return f"Created {path} ({len(content)} bytes, {_line_range('', content)})"
        except Exception as e:
            last_err = e
            if _is_transient(e) and attempt < _MAX_RETRIES - 1:
                logger.warning("file_create retry %d/%d path_len=%d: %s", attempt + 1, _MAX_RETRIES, len(path), e)
                await asyncio.sleep(1.0 * (attempt + 1))
                continue
            break
    return file_effect_error(_write_effect(last_err), f"Error creating {path}: {last_err}")


def _write_effect(error: Exception | None) -> EffectState:
    return classify_effect(error) if error is not None else EFFECT_NONE


@tool
async def read(path: str, offset: int = 0, limit: int = 0, encoding: str = "") -> str:
    """Read a **text** file's content. Use offset/limit for partial reads (line-based).
    encoding: optional, e.g. 'gbk', 'utf-8', 'shift_jis'. Leave empty for auto-detect.
    Relative paths are resolved to the agent working directory (agent_create).

    IMPORTANT: This tool is for plain-text files ONLY (txt, csv, json, py, js, html, md, etc.).
    Do NOT use it for binary files such as PDF, DOCX, XLSX, PPTX, images, audio, or video.
    For those, use shell_execute to run Python with the appropriate library (pdfplumber, python-docx, openpyxl, etc.).

    Output is capped; base64 / data URL payloads are truncated rather than returned in full.
    Never read an encoded blob back into the conversation — process it in shell_execute instead."""
    return await _read_one(path, offset, limit, encoding, FILE_READ_MAX_CHARS)


async def _read_one(path: str, offset: int, limit: int, encoding: str, max_chars: int) -> str:
    proxy = _proxy()
    try:
        tid = fs_scope_thread_id()
        normalized_path = _normalize_relative_prefix(path)
        result = await proxy.file_read_range(
            normalized_path,
            encoding=encoding or None,
            thread_id=tid,
            offset=max(0, offset),
            limit=max(0, limit),
            max_bytes=max_chars,
        )
        # 只在展示这一路占位：modify 用 proxy.file_read 读原文再整份写回，不经过这里，文件里的 NUL 字节不变。
        content = mask_nul(str(result["content"]))
        returned_lines = int(result.get("returned_lines", len(content.split("\n"))))
        lines = content.split("\n") if returned_lines > 0 else []
        start = int(result.get("start_line", max(0, offset)))
        next_offset = result.get("next_offset")
        requested_limit_satisfied = limit > 0 and returned_lines >= limit
        source_truncated = bool(result.get("truncated", False)) and (
            not requested_limit_satisfied or next_offset is None
        )
        return render_read_output(
            lines,
            start,
            None,
            source_truncated=source_truncated,
            next_offset=next_offset,
            max_chars=max_chars,
        )
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 404:
            return file_effect_error(EFFECT_NONE, _read_not_found_message(path))
        return file_effect_error(EFFECT_NONE, f"Error reading {path}: {e}")
    except Exception as e:
        return file_effect_error(EFFECT_NONE, f"Error reading {path}: {e}")


@tool
async def grep(
    query: str,
    path: str = GREP_DEFAULT_PATH,
    glob: str | None = None,
    regex: bool = False,
    case_sensitive: bool = False,
    context: int = GREP_DEFAULT_CONTEXT,
    limit: int = GREP_DEFAULT_LIMIT,
    mode: str = GREP_MODE_CONTENT,
) -> str:
    """Search text files with ripgrep.

    Use mode='content' to search file contents, or mode='files' to search file names/paths.
    path may be a file or directory and is checked by the Rust Security Gateway before search.
    """
    tid = fs_scope_thread_id()
    if not query or not query.strip():
        return GREP_QUERY_REQUIRED
    try:
        result = await _proxy().search(
            query=query,
            path=path,
            mode=mode,
            glob=glob,
            regex=regex,
            case_sensitive=case_sensitive,
            context=context,
            limit=limit,
            thread_id=tid,
        )
        return str(result.get("output", ""))
    except Exception as e:
        return f"Error running grep for {path}: {e}"


def _apply_edits(path: str, content: str, edits: list[tuple[str, str]]) -> tuple[str, str] | str:
    """按原文件定位全部替换并一次拼出新内容；返回 (新内容, 行号说明) 或错误消息。

    每条 old_text 都在**原文件**里定位（不受前面替换结果影响），必须唯一且互不重叠。
    """
    multi = len(edits) > 1
    spans: list[tuple[int, int, str, str]] = []
    for index, (old_text, new_text) in enumerate(edits, 1):
        field = f"edits[{index}].old_text" if multi else "old_text"
        count = content.count(old_text) if old_text else 0
        if count == 0:
            return file_effect_error(
                EFFECT_NONE,
                f"Error: {field} not found in {path}. "
                f"请先用 text_file.read 查看文件当前内容，确认 {field} 与文件逐字符一致"
                "（含空白/缩进/换行）后重试 text_file.modify；不要改用 terminal.execute 重写文件。",
            )
        if count > 1:
            return file_effect_error(
                EFFECT_NONE,
                f"Error: {field} found {count} times, must be unique. "
                f"请在 {field} 中包含更多上下文（前后几行）使其唯一后重试 text_file.modify；"
                "不要改用 terminal.execute 重写文件。",
            )
        start = content.index(old_text)
        spans.append((start, start + len(old_text), new_text, field))
    spans.sort()
    for prev, nxt in zip(spans, spans[1:], strict=False):
        if prev[1] > nxt[0]:
            return file_effect_error(
                EFFECT_NONE,
                f"Error: {prev[3]} 与 {nxt[3]} 在文件中的范围重叠。"
                "请把重叠的两处合并成一条 edit 后重试 text_file.modify。",
            )
    parts: list[str] = []
    ranges: list[str] = []
    cursor = 0
    lines_before = 0
    for start, end, new_text, _ in spans:
        unchanged = content[cursor:start]
        lines_before += unchanged.count("\n")
        first, last = _line_span(lines_before, new_text)
        ranges.append(f"{first}-{last}")
        parts += [unchanged, new_text]
        lines_before += new_text.count("\n")
        cursor = end
    parts.append(content[cursor:])
    return "".join(parts), f"lines {', '.join(ranges)}"


@tool
async def file_modify(
    path: str,
    old_text: str | None = None,
    new_text: str | None = None,
    edits: list[dict[str, str]] | None = None,
) -> str:
    """The **only correct tool** for modifying existing text files: replaces old_text exactly with new_text (edits the source file in place).

    For one change pass old_text/new_text; for several non-adjacent changes in one file pass edits=[{old_text, new_text}, ...]
    to write them at once. Each old_text must be unique in the file and must not overlap; if it is not unique, add more context lines and retry.
    path is absolute or workspace-relative. Never rewrite text files with terminal.execute instead:
    only this tool goes through pre-write approval and output registration."""
    if denied := _rule_proposal_bypass(path):
        return denied
    pairs = (
        [(str(e.get("old_text") or ""), str(e.get("new_text") or "")) for e in edits]
        if edits
        else [(old_text or "", new_text or "")]
    )
    proxy = _proxy()
    tid = fs_scope_thread_id()
    try:
        content = await proxy.file_read(path, thread_id=tid)
    except Exception as e:
        return file_effect_error(EFFECT_NONE, f"Error modifying {path}: {e}")
    applied = _apply_edits(path, content, pairs)
    if isinstance(applied, str):
        return applied
    new_content, written_lines = applied
    guard_msg = await _path_write_guard(path, tid)
    if guard_msg:
        return guard_msg
    last_err: Exception | None = None
    for attempt in range(_MAX_RETRIES):
        try:
            await proxy.file_write(path, new_content, thread_id=tid)
            _reload_skills_if_needed(path)
            return f"Modified {path} ({written_lines})"
        except Exception as e:
            last_err = e
            if _is_transient(e) and attempt < _MAX_RETRIES - 1:
                logger.warning("file_modify retry %d/%d path_len=%d: %s", attempt + 1, _MAX_RETRIES, len(path), e)
                await asyncio.sleep(1.0 * (attempt + 1))
                continue
            break
    return file_effect_error(_write_effect(last_err), f"Error modifying {path}: {last_err}")


_TEXT_FILE_REQUEST = TEXT_FILE_REQUEST  # 兼容旧引用（测试直接用它校验入参）


async def _dispatch_text_file(action: str = "", **kwargs: Any) -> str:
    request = parse_text_file_request(_TEXT_FILE_REQUEST, action, kwargs)
    payload = request.model_dump(exclude={"action"})
    if isinstance(request, TextFileRead):
        if request.files is not None:
            return await read_batch(request.files, request.encoding, _read_one)
        return await _read_one(request.path or "", request.offset, request.limit, request.encoding, FILE_READ_MAX_CHARS)
    if isinstance(request, TextFileSearch):
        return await grep.coroutine(**payload)  # type: ignore[misc]
    if isinstance(request, TextFileCreate):
        return await file_create.coroutine(**payload)  # type: ignore[misc]
    return await file_modify.coroutine(**payload)  # type: ignore[misc]


text_file = StructuredTool.from_function(
    coroutine=_dispatch_text_file,
    name="text_file",
    description=TEXT_FILE_TOOL_DESCRIPTION,
    args_schema=_TEXT_FILE_REQUEST.json_schema(),
)


ALL_FILE_TOOLS = [text_file]
