"""`pdf_read` 的页码范围解析（从 `pdf_tool.py` 原样拆出，给版面增强的接入腾出行数）。"""

from __future__ import annotations

import re


def parse_page_range(pages_str: str, total_pages: int) -> list[int]:
    """Parse '1-3', '5', '1,3,5' into 0-based indices."""
    if not pages_str or not pages_str.strip():
        return list(range(total_pages))

    indices: list[int] = []
    for part in re.split(r"[,;]\s*", pages_str.strip()):
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(\d+)\s*[-–]\s*(\d+)$", part)
        if m:
            start, end = int(m.group(1)), int(m.group(2))
            for p in range(max(1, start), min(total_pages, end) + 1):
                indices.append(p - 1)
        elif part.isdigit():
            p = int(part)
            if 1 <= p <= total_pages:
                indices.append(p - 1)

    seen: set[int] = set()
    unique: list[int] = []
    for i in indices:
        if i not in seen:
            seen.add(i)
            unique.append(i)
    return unique
