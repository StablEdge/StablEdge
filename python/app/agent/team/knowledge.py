"""角色私有资料：``<user_root>/team/roles/<角色 id>/knowledge/`` 里用户放的文件。

宿主负责增删文件；这里把每个文件抽成纯文本、切段缓存在旁边的 ``knowledge.cache/``，
并写 ``knowledge.index.json``（宿主按 ``size`` 对上之后读 ``readable`` 提示「读不了」）。
抽文本复用知识库的 ``extract_text``（支持 PDF / Word / 文本类）。索引是增量的：
大小和修改时间都没变的文件不重抽；搜索前也会先补一次，宿主那次建索引没成功也不影响。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
from pathlib import Path
from typing import Any

from app.agent.team.constants import (
    KNOWLEDGE_CACHE_DIR,
    KNOWLEDGE_DIR,
    KNOWLEDGE_INDEX_FILE,
    KNOWLEDGE_READ_MAX_SEGMENTS,
    KNOWLEDGE_SEARCH_LIMIT,
    KNOWLEDGE_SEGMENT_CHARS,
    KNOWLEDGE_SNIPPET_CHARS,
    ROLE_DATA_DIR,
)
from app.config import config
from app.kb.extract import KBUnsupportedFileError, extract_text

logger = logging.getLogger(__name__)

_ROLE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def role_dir(role_id: str) -> Path | None:
    if not config.user_root or not _ROLE_ID.match(role_id):
        return None
    return Path(config.user_root) / ROLE_DATA_DIR / role_id


def _lock(role_id: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(role_id, threading.Lock())


def split_segments(text: str) -> list[str]:
    """按空行分段，攒到约 ``KNOWLEDGE_SEGMENT_CHARS`` 一段；单段太长就硬切。"""
    segments: list[str] = []
    current = ""
    for block in re.split(r"\n\s*\n", text):
        block = block.strip()
        while len(block) > KNOWLEDGE_SEGMENT_CHARS:
            if current:
                segments.append(current)
                current = ""
            segments.append(block[:KNOWLEDGE_SEGMENT_CHARS])
            block = block[KNOWLEDGE_SEGMENT_CHARS:].strip()
        if not block:
            continue
        if current and len(current) + len(block) + 2 > KNOWLEDGE_SEGMENT_CHARS:
            segments.append(current)
            current = block
        else:
            current = f"{current}\n\n{block}" if current else block
    if current:
        segments.append(current)
    return segments


def _cache_name(name: str) -> str:
    return hashlib.sha1(name.encode("utf-8")).hexdigest() + ".json"


def _read_json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _write_json(path: Path, value: dict[str, Any]) -> None:
    temp = path.with_name(f".{path.name}.partial")
    temp.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def _source_files(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return sorted((p for p in folder.iterdir() if p.is_file() and not p.name.startswith(".")), key=lambda p: p.name)


def _extract(path: Path, cache: Path) -> dict[str, Any]:
    try:
        text = extract_text(path.name, path.read_bytes())
    except Exception as error:
        (cache / _cache_name(path.name)).unlink(missing_ok=True)
        if isinstance(error, KBUnsupportedFileError):
            return {"readable": False, "reason": str(error)}
        logger.warning("knowledge extract failed: %s", type(error).__name__)
        return {"readable": False, "reason": type(error).__name__}
    segments = split_segments(text)
    cache.mkdir(parents=True, exist_ok=True)
    _write_json(cache / _cache_name(path.name), {"name": path.name, "segments": segments})
    return {"readable": bool(segments), "segments": len(segments)}


def build_index(role_id: str) -> dict[str, dict[str, Any]]:
    """补齐这个角色的资料索引并返回 ``{文件名: 条目}``；没有资料文件夹时为空。"""
    base = role_dir(role_id)
    if base is None:
        return {}
    with _lock(role_id):
        index_path = base / KNOWLEDGE_INDEX_FILE
        cache = base / KNOWLEDGE_CACHE_DIR
        old = dict(_read_json(index_path).get("files") or {})
        files: dict[str, dict[str, Any]] = {}
        for path in _source_files(base / KNOWLEDGE_DIR):
            stat = path.stat()
            seen = old.get(path.name) or {}
            if seen.get("size") == stat.st_size and seen.get("mtime_ns") == stat.st_mtime_ns:
                files[path.name] = seen
                continue
            files[path.name] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns, **_extract(path, cache)}
        for name in set(old) - set(files):
            (cache / _cache_name(name)).unlink(missing_ok=True)
        if files != old:
            base.mkdir(parents=True, exist_ok=True)
            _write_json(index_path, {"files": files})
        return files


def _segments(role_id: str, name: str) -> list[str]:
    base = role_dir(role_id)
    if base is None:
        return []
    data = _read_json(base / KNOWLEDGE_CACHE_DIR / _cache_name(name))
    return [str(item) for item in data.get("segments") or []]


def _terms(query: str) -> list[str]:
    return [term for term in query.lower().split() if term]


def _score(text: str, terms: list[str]) -> int:
    """整词命中算 10 分；中文没空格，再按两字片段命中各算 1 分。"""
    lowered = text.lower()
    score = 0
    for term in terms:
        score += 10 * lowered.count(term)
        if len(term) > 2 and not term.isascii():
            score += sum(1 for i in range(len(term) - 1) if term[i : i + 2] in lowered)
    return score


def _snippet(text: str, terms: list[str]) -> str:
    lowered = text.lower()
    hits = [lowered.find(term) for term in terms if term in lowered]
    start = max(0, min(hits) - KNOWLEDGE_SNIPPET_CHARS // 4) if hits else 0
    piece = " ".join(text[start : start + KNOWLEDGE_SNIPPET_CHARS].split())
    return ("…" if start else "") + piece


def search(role_id: str, query: str, limit: int = KNOWLEDGE_SEARCH_LIMIT) -> list[dict[str, Any]]:
    terms = _terms(query)
    if not terms:
        return []
    scored: list[tuple[int, str, int, str]] = []
    for name, entry in build_index(role_id).items():
        if not entry.get("readable"):
            continue
        name_bonus = _score(name, terms)
        for index, text in enumerate(_segments(role_id, name)):
            score = _score(text, terms) + name_bonus
            if score > 0:
                scored.append((score, name, index, text))
    scored.sort(key=lambda item: (-item[0], item[1], item[2]))
    return [
        {"file": name, "segment": index, "snippet": _snippet(text, terms)}
        for _, name, index, text in scored[: max(1, min(limit, KNOWLEDGE_SEARCH_LIMIT))]
    ]


def read(role_id: str, name: str, segment: int = 0, count: int = 1) -> dict[str, Any] | None:
    """读某个文件从第 ``segment`` 段起的几段；文件不在或读不了时为 None。"""
    entry = build_index(role_id).get(name)
    if not entry or not entry.get("readable"):
        return None
    segments = _segments(role_id, name)
    start = max(0, segment)
    picked = segments[start : start + max(1, min(count, KNOWLEDGE_READ_MAX_SEGMENTS))]
    return {"file": name, "segment": start, "total": len(segments), "text": "\n\n".join(picked)}
