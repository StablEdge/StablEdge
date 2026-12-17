"""技能自带文件（Level 3：reference / scripts / 模板）的定位、列举与读取。

**为什么不能让模型用 `read` 去读。** `read` / `grep` / `shell_execute` 都要过宿主
Security Gateway，而 `validate_path_for_thread` 在 access_scope 判定之前先跑产品
目录拦截：技能装在 `<user_root>/skills/...`，正好落在 `<config_dir>/StablEdge`
这个软保护根内（唯一豁免是 `conversations_dir`），一律 Deny。打包后的内置技能更
在 PyInstaller 的临时解压目录里，路径每次启动都变，正文里也没法写死。

于是 SKILL.md 里 `[manifest.md](manifest.md)` 这类相对链接以前**必然**解析失败：
`read` 把相对路径按当前 thread 的工作区 CWD 解析，结果要么 404，要么更糟——读到
工作区里另一个同名文件。这就是"召唤技能后附件/脚本模板找不到"的根因。

sidecar 读技能目录本来就不经网关（`SkillRegistry.load_instructions` 直接
`Path.read_text`），本模块沿用同一条路：**只**在已注册技能自己的目录内解析，
既不放宽宿主任何权限，也不受打包路径漂移影响。逃逸防线集中在
[`resolve_bundled_file`]——它是本模块唯一的 `Path` 出口，任何新增读写入口都必须
经过它。
"""

from __future__ import annotations

import os
import threading
import time
from collections import OrderedDict
from pathlib import Path, PurePosixPath
from typing import NamedTuple

from app.skills.constants import (
    SKILL_BUNDLED_LIST_CACHE_MAX_ENTRIES,
    SKILL_BUNDLED_LIST_RACY_SECONDS,
    SKILL_BUNDLED_READ_CHUNK_BYTES,
    SKILL_COPY_MAX_BYTES,
)
from app.skills.registry import SkillMetadata

#: 列举时跳过的目录/文件名段。`__pycache__` 是运行 `scripts/` 后的副产物，
#: 点开头的是 VCS 与系统元数据——两者都不是技能作者想让模型看见的东西。
_SKIPPED_SEGMENTS = frozenset({"__pycache__", "node_modules"})

#: SKILL.md 不进列举：它是 Level 2，召唤时已经整份在上下文里，再让模型读一遍
#: 纯属浪费窗口。
_SKILL_MANIFEST_NAME = "SKILL.md"

#: 列举条数上限。技能目录理论上可以塞进整个仓库，列举是"索引"不是"清单"。
LIST_MAX_ENTRIES = 200

#: 随技能正文进上下文的清单上限。比 `LIST_MAX_ENTRIES` 严得多：这段是每轮都在的
#: system prompt，超出部分让模型自己用 `list_files` 取。
MANIFEST_MAX_ENTRIES = 20


class BundledFileError(Exception):
    """定位/读取失败。消息直接回给模型，所以必须说清下一步怎么做。"""


class BundledFile(NamedTuple):
    """技能目录内的一个附带文件。`path` 始终是 POSIX 风格的相对路径。"""

    path: str
    size: int
    role: str | None = None


class BundledFilePage(NamedTuple):
    """有界文件索引页。"""

    entries: list[BundledFile]
    page: int
    page_size: int
    truncated: bool


class _ListingIndex(NamedTuple):
    """一次完整遍历的结果：按列举顺序排好的候选文件，及遍历到的每个目录的指纹。"""

    files: tuple[str, ...]
    #: (目录路径, st_ino, st_mtime_ns)
    directories: tuple[tuple[str, int, int], ...]


#: 技能目录 → 有序清单（LRU）。增删改名都会改变所在目录的 mtime，整目录替换会改变 st_ino，
#: 忽略规则又只看名字与类型，所以指纹全未变时清单与重新遍历一致；文件大小每页现取，不进缓存。
_LISTING_CACHE: OrderedDict[str, _ListingIndex] = OrderedDict()
_LISTING_LOCK = threading.Lock()


def skill_root(skill: SkillMetadata) -> Path:
    """技能目录。缺失/不存在都当作"这个技能没有附带文件"处理。"""
    if not skill.source_path:
        raise BundledFileError(f"技能 '{skill.name}' 没有磁盘目录（正文来自注册表内联内容），因此没有附带文件可读。")
    root = Path(skill.source_path)
    if not root.is_dir():
        raise BundledFileError(f"技能 '{skill.name}' 的目录已不存在：{skill.source_path}。请重新安装该技能。")
    return root


def resolve_bundled_file(skill: SkillMetadata, relative_path: str) -> Path:
    """把技能正文里的相对路径解析成绝对路径，越界一律拒绝。

    只接受技能目录内的相对路径：绝对路径、`~`、`..` 逃逸、以及符号链接指向目录外
    的情况全部拒绝。`resolve()` 之后再做包含判断，才能同时挡住 `a/../../b` 这种
    字面量绕过与链接绕过。
    """
    root = skill_root(skill)
    raw = (relative_path or "").strip().replace("\\", "/")
    if not raw:
        raise BundledFileError("path 不能为空：给出技能目录内的相对路径，如 'reference.md'。")

    candidate = PurePosixPath(raw)
    # Windows 盘符（`C:/x`）在 PurePosixPath 里不算绝对路径，得单独挡。
    if candidate.is_absolute() or raw.startswith("~") or ":" in candidate.parts[0]:
        raise BundledFileError(f"path 必须是技能目录内的相对路径，不接受绝对路径或家目录：{relative_path}")

    root_resolved = root.resolve()
    resolved = (root_resolved / candidate).resolve()
    if not resolved.is_relative_to(root_resolved):
        raise BundledFileError(f"path 越出了技能 '{skill.name}' 的目录，已拒绝：{relative_path}")

    if resolved.is_dir():
        raise BundledFileError(f"'{raw}' 是目录不是文件。用 action='list_files' 看这个技能有哪些附带文件。")
    if not resolved.is_file():
        available = ", ".join(entry.path for entry in list_bundled_files(skill)) or "(无)"
        raise BundledFileError(f"技能 '{skill.name}' 目录下没有 '{raw}'。该技能的附带文件：{available}")
    return resolved


def list_bundled_page(
    skill: SkillMetadata,
    *,
    page: int = 1,
    page_size: int = LIST_MAX_ENTRIES,
) -> BundledFilePage:
    """列举一页安全文件；目录在遍历阶段剪枝，role 仅作注解。

    有序清单按技能目录缓存（见 `_listing_index`），翻页只按下标取本页并现取大小，
    不再每页从头遍历整棵目录。页内大小读取失败的文件跳过且不计数，与逐文件遍历时一致。
    """
    root = skill_root(skill)
    declared_roles = (
        {resource.path: resource.role for resource in skill.progressive.resources} if skill.progressive else {}
    )
    files = _listing_index(root).files
    entries: list[BundledFile] = []
    safe_page = max(1, page)
    safe_size = max(1, min(page_size, LIST_MAX_ENTRIES))
    start = (safe_page - 1) * safe_size
    stop = start + safe_size
    seen = start
    truncated = False
    for index in range(start, len(files)):
        if seen >= stop:
            truncated = True
            break
        relative_path = files[index]
        try:
            size = (root / relative_path).stat().st_size
        except OSError:
            continue
        entries.append(BundledFile(relative_path, size, declared_roles.get(relative_path)))
        seen += 1
    return BundledFilePage(entries, safe_page, safe_size, truncated)


def _walk_listing(root: Path) -> tuple[_ListingIndex, bool]:
    """完整遍历一次，返回（清单，是否可缓存）。顺序：每层先本层文件（名字升序），再按名字升序进子目录。"""
    racy_after_ns = time.time_ns() - int(SKILL_BUNDLED_LIST_RACY_SECONDS * 1_000_000_000)
    files: list[str] = []
    directories: list[tuple[str, int, int]] = []
    cacheable = True
    for current, subdirectories, filenames in os.walk(root, topdown=True, followlinks=False):
        try:
            info = os.stat(current)
        except OSError:
            cacheable = False
        else:
            cacheable = cacheable and info.st_mtime_ns < racy_after_ns
            directories.append((current, info.st_ino, info.st_mtime_ns))
        subdirectories[:] = sorted(
            directory
            for directory in subdirectories
            if directory not in _SKIPPED_SEGMENTS and not directory.startswith(".")
        )
        current_path = Path(current)
        for filename in sorted(filenames):
            if filename.startswith("."):
                continue
            path = current_path / filename
            relative = path.relative_to(root)
            if len(relative.parts) == 1 and relative.name == _SKILL_MANIFEST_NAME:
                continue
            if path.is_symlink() or not path.is_file():
                continue
            files.append(relative.as_posix())
    return _ListingIndex(tuple(files), tuple(directories)), cacheable


def _index_is_fresh(index: _ListingIndex) -> bool:
    for directory, inode, mtime_ns in index.directories:
        try:
            info = os.stat(directory)
        except OSError:
            return False
        if (info.st_ino, info.st_mtime_ns) != (inode, mtime_ns):
            return False
    return True


def _listing_index(root: Path) -> _ListingIndex:
    """取技能目录的有序清单：缓存里的目录指纹全未变就复用，否则重新遍历。"""
    key = str(root)
    with _LISTING_LOCK:
        cached = _LISTING_CACHE.get(key)
    if cached is not None and _index_is_fresh(cached):
        with _LISTING_LOCK:
            if key in _LISTING_CACHE:
                _LISTING_CACHE.move_to_end(key)
        return cached
    index, cacheable = _walk_listing(root)
    with _LISTING_LOCK:
        if cacheable:
            _LISTING_CACHE[key] = index
            _LISTING_CACHE.move_to_end(key)
            while len(_LISTING_CACHE) > SKILL_BUNDLED_LIST_CACHE_MAX_ENTRIES:
                _LISTING_CACHE.popitem(last=False)
        else:
            _LISTING_CACHE.pop(key, None)
    return index


def clear_bundled_list_cache() -> None:
    """清空列举缓存（测试用）。"""
    with _LISTING_LOCK:
        _LISTING_CACHE.clear()


def list_bundled_files(skill: SkillMetadata) -> list[BundledFile]:
    """兼容入口：返回文件索引第一页。"""
    return list_bundled_page(skill).entries


def render_bundled_manifest(skill: SkillMetadata) -> str:
    """技能自带文件清单 + 怎么读的指引；没有附带文件（或目录已失效）时返回空串。

    这段跟着技能正文一起进上下文（`agent_mode._skill_sections` 与 `skill` 工具的
    load 输出），有两个作用：一是把"有哪些文件"变成已知事实，模型不必再猜
    `reference.md` 存不存在；二是明说这些文件**不在工作区**，堵掉"拿相对路径去
    `read`"这条必然失败的路。
    """
    try:
        page = list_bundled_page(skill)
    except BundledFileError:
        return ""
    entries = page.entries
    if not entries:
        return ""

    lines = [
        f"本技能自带以下文件，它们在技能目录内、**不在工作区**，"
        f"只能用 `skill(action='read_file', skill_name='{skill.name}', path='<下表路径>', "
        "action_name='读取技能文件')` 读取；"
        "需要执行或作为模板处理的（脚本、Office 模板等）先用 "
        f"`skill(action='copy_file', skill_name='{skill.name}', path='<下表路径>', "
        "action_name='复制技能文件')` 复制到工作区。"
        "不要用 text_file / terminal 直接访问这些路径，也不要去工作区找同名文件。",
    ]
    shown = entries[:MANIFEST_MAX_ENTRIES]
    lines.extend(f"- {entry.path}" + (f" [{entry.role}]" if entry.role else "") for entry in shown)
    if len(entries) > len(shown) or page.truncated:
        lines.append(
            "- …索引已截断，"
            f"用 `skill(action='list_files', skill_name='{skill.name}', page=1, "
            "action_name='列出技能文件')` 分页查看。"
        )
    return "\n".join(lines) + "\n\n"


def read_bundled_text(path: Path) -> str:
    """按 UTF-8 读文本；二进制（模板、图片等）明确报错而不是回一堆乱码。"""
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise BundledFileError(f"读取失败：{exc}") from exc
    if b"\x00" in raw[:8192]:
        raise BundledFileError(
            f"'{path.name}' 是二进制文件，不能作为文本读取。"
            "需要用它就改用 action='copy_file' 复制到工作区，再用对应工具处理。"
        )
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("utf-8", errors="replace")


def read_bundled_bytes(path: Path, max_bytes: int = SKILL_COPY_MAX_BYTES) -> bytes:
    """原样读字节（复制到工作区用；脚本、二进制模板都走这里）。

    调用方要整份字节经 loopback 送回宿主，所以仍返回完整 `bytes`；但按块读、最多读到
    `max_bytes + 1` 字节：文件在 stat 之后变大也会在超限时中止，而不是整个读进内存。
    """
    buffer = bytearray()
    try:
        with path.open("rb") as handle:
            while chunk := handle.read(min(SKILL_BUNDLED_READ_CHUNK_BYTES, max_bytes + 1 - len(buffer))):
                buffer += chunk
                if len(buffer) > max_bytes:
                    raise BundledFileError(f"'{path.name}' 超过 {max_bytes} 字节上限，已中止读取，不能复制到工作区。")
    except OSError as exc:
        raise BundledFileError(f"读取失败：{exc}") from exc
    return bytes(buffer)
