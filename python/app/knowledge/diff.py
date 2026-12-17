"""确认卡用的「渲染后修改对比」：按 Markdown 块（空行分隔，围栏代码块整体算一块）比对。

按块而不是按行切，是为了让每个片段都能单独渲染：按行切会把代码块、列表拆成半截，
渲染出来的对比反而失真。只输出发生变化的块，前端把每段的修改前后各自渲染。
"""

from __future__ import annotations

import difflib
import re
from dataclasses import dataclass

from app.knowledge.constants import DIFF_HUNK_MAX_CHARS, DIFF_MAX_HUNKS

_FENCE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_BLOCK_JOINER = "\n\n"


@dataclass(frozen=True, slots=True)
class DiffHunk:
    before: str
    after: str
    before_truncated: bool
    after_truncated: bool


@dataclass(frozen=True, slots=True)
class BlockDiff:
    hunks: list[DiffHunk]
    omitted_hunks: int


def split_blocks(markdown: str) -> list[str]:
    """把正文切成块：空行分隔，围栏代码块内的空行不切。"""
    blocks: list[str] = []
    current: list[str] = []
    fence = ""
    for line in markdown.splitlines():
        match = _FENCE_RE.match(line)
        if fence:
            current.append(line)
            if match and match.group(1)[0] == fence[0] and len(match.group(1)) >= len(fence):
                fence = ""
            continue
        if match:
            fence = match.group(1)
            current.append(line)
            continue
        if line.strip():
            current.append(line)
        elif current:
            blocks.append("\n".join(current))
            current = []
    if current:
        blocks.append("\n".join(current))
    return blocks


def _clip(text: str) -> tuple[str, bool]:
    if len(text) <= DIFF_HUNK_MAX_CHARS:
        return text, False
    return text[:DIFF_HUNK_MAX_CHARS], True


def block_diff(before: str, after: str) -> BlockDiff:
    """只保留变化的块；超过 ``DIFF_MAX_HUNKS`` 段时截断并给出省略段数。"""
    old_blocks = split_blocks(before)
    new_blocks = split_blocks(after)
    matcher = difflib.SequenceMatcher(a=old_blocks, b=new_blocks, autojunk=False)
    hunks: list[DiffHunk] = []
    changed = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        changed += 1
        if len(hunks) >= DIFF_MAX_HUNKS:
            continue
        old_text, old_cut = _clip(_BLOCK_JOINER.join(old_blocks[i1:i2]))
        new_text, new_cut = _clip(_BLOCK_JOINER.join(new_blocks[j1:j2]))
        hunks.append(DiffHunk(old_text, new_text, old_cut, new_cut))
    return BlockDiff(hunks=hunks, omitted_hunks=changed - len(hunks))
