"""Shared, bounded line rendering for text-reading tools."""

from __future__ import annotations

from app.tools.file_constants import FILE_READ_MAX_CHARS, FILE_READ_MAX_LINE_CHARS

WORKSPACE_LOCATE_HINT = "定位内容请用 grep。"
WORKSPACE_BINARY_HINT = "base64、data URL 等二进制编码内容不要读进上下文——改用 terminal 在本地处理并只回传结果。"
SKILL_LOCATE_HINT = "定位其它内容请调整 offset/limit，或读取封面中的章节索引。"
SKILL_BINARY_HINT = "脚本、模板和其它二进制资源不要读进上下文，应按资源用途处理。"


def _clip_line(line: str) -> str:
    if len(line) <= FILE_READ_MAX_LINE_CHARS:
        return line
    return f"{line[:FILE_READ_MAX_LINE_CHARS]}…[本行共 {len(line)} 字符，已截断]"


def render_read_output(
    lines: list[str],
    start: int,
    total_lines: int | None,
    *,
    locate_hint: str = WORKSPACE_LOCATE_HINT,
    binary_hint: str = WORKSPACE_BINARY_HINT,
    source_truncated: bool = False,
    next_offset: int | None = None,
    max_chars: int = FILE_READ_MAX_CHARS,
) -> str:
    """Render numbered lines with deterministic context-window bounds.

    *max_chars* 默认是单文件读取上限；批量读把总预算分给各文件时传入每份的额度。
    """
    rendered: list[str] = []
    used = 0
    line_truncated = False
    for offset_index, line in enumerate(lines):
        line_truncated = line_truncated or len(line) > FILE_READ_MAX_LINE_CHARS
        entry = f"{start + offset_index + 1}|{_clip_line(line)}"
        if used + len(entry) > max_chars:
            break
        rendered.append(entry)
        used += len(entry) + 1

    if len(rendered) == len(lines) and not line_truncated and not source_truncated:
        return "\n".join(rendered)

    last_line = start + len(rendered)
    total_description = f"文件共 {total_lines} 行" if total_lines is not None else "文件仍有后续内容"
    continuation = (
        f"继续读请使用 offset={next_offset} 并设置合适的 limit"
        if next_offset is not None
        else "当前片段达到上限，请缩小 offset/limit 或用 grep 定位"
    )
    rendered.append(
        f"[read 已截断：{total_description}，本次返回第 {start + 1}-{last_line} 行，"
        f"上限 {max_chars} 字符/行内 {FILE_READ_MAX_LINE_CHARS} 字符。"
        f"{continuation}，{locate_hint}{binary_hint}]"
    )
    return "\n".join(rendered)
