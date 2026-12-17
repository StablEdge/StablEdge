"""技能自带文件的定位与读取（`app.skills.bundled`）。

重点在**逃逸防线**：`resolve_bundled_file` 是本模块唯一的 `Path` 出口，模型能把任意
字符串塞进 `path`，所以 `..`、绝对路径、盘符、软链接每一条都必须单独钉住——漏一条就
等于把整个磁盘的读权限交出去（技能读取不经宿主网关，见模块说明）。
"""

from __future__ import annotations

import os
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from app.skills.bundled import (
    _LISTING_CACHE,
    _SKILL_MANIFEST_NAME,
    _SKIPPED_SEGMENTS,
    LIST_MAX_ENTRIES,
    MANIFEST_MAX_ENTRIES,
    BundledFile,
    BundledFileError,
    BundledFilePage,
    clear_bundled_list_cache,
    list_bundled_files,
    list_bundled_page,
    read_bundled_bytes,
    read_bundled_text,
    render_bundled_manifest,
    resolve_bundled_file,
)
from app.skills.constants import SKILL_BUNDLED_READ_CHUNK_BYTES
from app.skills.registry import SkillMetadata


def _skill(source_path: str, name: str = "demo") -> SkillMetadata:
    return SkillMetadata(name=name, description="d", source_path=source_path)


class ResolveBundledFileTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name) / "demo"
        (self.root / "scripts").mkdir(parents=True)
        (self.root / "SKILL.md").write_text("body", encoding="utf-8")
        (self.root / "reference.md").write_text("ref", encoding="utf-8")
        (self.root / "scripts" / "run.py").write_text("print(1)", encoding="utf-8")
        self.skill = _skill(str(self.root))

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_resolves_relative_path_inside_skill_dir(self) -> None:
        self.assertEqual(
            resolve_bundled_file(self.skill, "reference.md"),
            (self.root / "reference.md").resolve(),
        )

    def test_accepts_windows_style_separator(self) -> None:
        # 模型会照抄 SKILL.md 里的 `scripts\run.py`，两种分隔符都得认。
        self.assertEqual(
            resolve_bundled_file(self.skill, "scripts\\run.py"),
            (self.root / "scripts" / "run.py").resolve(),
        )

    def test_rejects_dot_dot_escape(self) -> None:
        outside = Path(self._tmp.name) / "secret.txt"
        outside.write_text("secret", encoding="utf-8")
        with self.assertRaises(BundledFileError) as ctx:
            resolve_bundled_file(self.skill, "../secret.txt")
        self.assertIn("越出", str(ctx.exception))

    def test_rejects_dot_dot_hidden_mid_path(self) -> None:
        # `a/../../b` 逐段看着都在目录内，只有 resolve 之后才露出来。
        with self.assertRaises(BundledFileError):
            resolve_bundled_file(self.skill, "scripts/../../secret.txt")

    def test_rejects_absolute_path(self) -> None:
        with self.assertRaises(BundledFileError) as ctx:
            resolve_bundled_file(self.skill, "/etc/passwd")
        self.assertIn("相对路径", str(ctx.exception))

    def test_rejects_windows_drive_path(self) -> None:
        # PurePosixPath 不认为 `C:/...` 是绝对路径，必须单独挡。
        with self.assertRaises(BundledFileError):
            resolve_bundled_file(self.skill, "C:/Windows/win.ini")

    def test_rejects_home_expansion(self) -> None:
        with self.assertRaises(BundledFileError):
            resolve_bundled_file(self.skill, "~/.ssh/id_rsa")

    def test_rejects_empty_path(self) -> None:
        with self.assertRaises(BundledFileError):
            resolve_bundled_file(self.skill, "   ")

    def test_rejects_symlink_pointing_outside(self) -> None:
        outside = Path(self._tmp.name) / "secret.txt"
        outside.write_text("secret", encoding="utf-8")
        link = self.root / "escape.txt"
        try:
            os.symlink(outside, link)
        except (OSError, NotImplementedError):
            self.skipTest("当前环境不允许创建符号链接")
        with self.assertRaises(BundledFileError):
            resolve_bundled_file(self.skill, "escape.txt")

    def test_directory_is_not_a_file(self) -> None:
        with self.assertRaises(BundledFileError) as ctx:
            resolve_bundled_file(self.skill, "scripts")
        self.assertIn("list_files", str(ctx.exception))

    def test_missing_file_lists_what_exists(self) -> None:
        # 报错要能自纠：告诉模型这个技能到底带了什么，省掉一轮瞎猜。
        with self.assertRaises(BundledFileError) as ctx:
            resolve_bundled_file(self.skill, "nope.md")
        message = str(ctx.exception)
        self.assertIn("reference.md", message)
        self.assertIn("scripts/run.py", message)

    def test_skill_without_source_path(self) -> None:
        with self.assertRaises(BundledFileError):
            resolve_bundled_file(_skill(""), "reference.md")

    def test_skill_dir_gone(self) -> None:
        with self.assertRaises(BundledFileError) as ctx:
            resolve_bundled_file(_skill(str(self.root / "missing")), "reference.md")
        self.assertIn("重新安装", str(ctx.exception))


class ListBundledFilesTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name) / "demo"
        (self.root / "scripts" / "__pycache__").mkdir(parents=True)
        (self.root / ".git").mkdir(parents=True)
        (self.root / "SKILL.md").write_text("body", encoding="utf-8")
        (self.root / "reference.md").write_text("ref", encoding="utf-8")
        (self.root / "scripts" / "run.py").write_text("print(1)", encoding="utf-8")
        (self.root / "scripts" / "__pycache__" / "run.pyc").write_bytes(b"\x00")
        (self.root / ".git" / "config").write_text("x", encoding="utf-8")
        self.skill = _skill(str(self.root))

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_lists_posix_relative_paths_and_skips_noise(self) -> None:
        paths = [entry.path for entry in list_bundled_files(self.skill)]
        # SKILL.md 是 Level 2（召唤时整份已在上下文），`__pycache__` 是跑脚本的副产物，
        # 点开头是 VCS 元数据——三者都不该出现在"技能带了什么"里。
        self.assertEqual(paths, ["reference.md", "scripts/run.py"])

    def test_reports_size(self) -> None:
        sizes = {entry.path: entry.size for entry in list_bundled_files(self.skill)}
        self.assertEqual(sizes["reference.md"], 3)

    def test_manifest_names_files_and_forbids_read(self) -> None:
        manifest = render_bundled_manifest(self.skill)
        self.assertIn("reference.md", manifest)
        self.assertIn("scripts/run.py", manifest)
        self.assertIn("read_file", manifest)
        self.assertIn("copy_file", manifest)
        # 这句是整段的目的：模型此前正是拿相对路径去 read 才踩的坑。
        self.assertIn("不在工作区", manifest)

    def test_manifest_empty_when_no_bundled_files(self) -> None:
        bare = Path(self._tmp.name) / "bare"
        bare.mkdir()
        (bare / "SKILL.md").write_text("body", encoding="utf-8")
        self.assertEqual(render_bundled_manifest(_skill(str(bare))), "")

    def test_manifest_survives_missing_dir(self) -> None:
        # 提示词构造期不能因为技能目录没了就炸掉整轮对话。
        self.assertEqual(render_bundled_manifest(_skill(str(self.root / "gone"))), "")

    def test_manifest_caps_entries_and_points_at_list_files(self) -> None:
        many = Path(self._tmp.name) / "many"
        many.mkdir()
        for index in range(MANIFEST_MAX_ENTRIES + 5):
            (many / f"doc{index:03d}.md").write_text("x", encoding="utf-8")
        manifest = render_bundled_manifest(_skill(str(many)))
        self.assertEqual(manifest.count("\n- "), MANIFEST_MAX_ENTRIES + 1)
        self.assertIn("list_files", manifest.rsplit("\n", 1)[0])


class ReadBundledTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_reads_utf8_text(self) -> None:
        path = self.root / "a.md"
        path.write_text("中文内容", encoding="utf-8")
        self.assertEqual(read_bundled_text(path), "中文内容")

    def test_binary_is_refused_with_copy_hint(self) -> None:
        path = self.root / "template.docx"
        path.write_bytes(b"PK\x03\x04\x00\x00binary")
        with self.assertRaises(BundledFileError) as ctx:
            read_bundled_text(path)
        self.assertIn("copy_file", str(ctx.exception))

    def test_bytes_read_is_verbatim(self) -> None:
        path = self.root / "template.docx"
        payload = b"PK\x03\x04\x00\x00binary"
        path.write_bytes(payload)
        self.assertEqual(read_bundled_bytes(path), payload)

    def test_bytes_read_spans_multiple_chunks(self) -> None:
        path = self.root / "big.bin"
        payload = bytes(index % 251 for index in range(SKILL_BUNDLED_READ_CHUNK_BYTES * 2 + 3))
        path.write_bytes(payload)
        self.assertEqual(read_bundled_bytes(path), payload)

    def test_bytes_read_accepts_exactly_max_bytes(self) -> None:
        path = self.root / "edge.bin"
        payload = b"x" * (SKILL_BUNDLED_READ_CHUNK_BYTES + 1)
        path.write_bytes(payload)
        self.assertEqual(read_bundled_bytes(path, max_bytes=len(payload)), payload)

    def test_bytes_read_over_limit_aborts(self) -> None:
        # 文件在调用方 stat 之后变大时也要在读到上限时中止，而不是整个读进内存。
        path = self.root / "grown.bin"
        path.write_bytes(b"x" * (SKILL_BUNDLED_READ_CHUNK_BYTES * 2))
        with self.assertRaises(BundledFileError) as ctx:
            read_bundled_bytes(path, max_bytes=SKILL_BUNDLED_READ_CHUNK_BYTES + 1)
        self.assertIn("上限", str(ctx.exception))

    def test_bytes_read_missing_file_reports_failure(self) -> None:
        with self.assertRaises(BundledFileError) as ctx:
            read_bundled_bytes(self.root / "missing.bin")
        self.assertIn("读取失败", str(ctx.exception))


def _reference_page(skill: SkillMetadata, page: int, page_size: int) -> BundledFilePage:
    """Q-81 之前的逐页从头遍历实现（逐字保留），只用于等价性比对。"""
    root = Path(skill.source_path)
    entries: list[BundledFile] = []
    safe_page = max(1, page)
    safe_size = max(1, min(page_size, LIST_MAX_ENTRIES))
    start = (safe_page - 1) * safe_size
    stop = start + safe_size
    seen = 0
    for current, directories, filenames in os.walk(root, topdown=True, followlinks=False):
        directories[:] = sorted(d for d in directories if d not in _SKIPPED_SEGMENTS and not d.startswith("."))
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
            if seen >= stop:
                return BundledFilePage(entries, safe_page, safe_size, True)
            if seen >= start:
                entries.append(BundledFile(relative.as_posix(), path.stat().st_size, None))
            seen += 1
    return BundledFilePage(entries, safe_page, safe_size, False)


def _age_tree(root: Path, seconds: int = 3600) -> None:
    """把所有目录的 mtime 调到过去，让清单越过「刚改过不入缓存」的窗口。"""
    stamp = time.time_ns() - seconds * 1_000_000_000
    for current, _directories, _files in os.walk(root):
        os.utime(current, ns=(stamp, stamp))


class ListBundledPageTests(unittest.TestCase):
    """分页结果与顺序必须和逐页从头遍历完全一致，缓存只省遍历。"""

    def setUp(self) -> None:
        clear_bundled_list_cache()
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name) / "demo"
        for relative in ("b/y", "b/__pycache__", ".git", "node_modules"):
            (self.root / relative).mkdir(parents=True)
        for relative in ("SKILL.md", "c.md", "a.md", ".dot.md", "b/x.md", "b/y/z.md", "b/SKILL.md"):
            (self.root / relative).write_text(relative, encoding="utf-8")
        for relative in ("b/__pycache__/q.pyc", ".git/config", "node_modules/n.js"):
            (self.root / relative).write_text("noise", encoding="utf-8")
        for index in range(4):
            (self.root / f"doc{index}.md").write_text("d" * index, encoding="utf-8")
        self.skill = _skill(str(self.root))
        self.key = str(self.root)

    def tearDown(self) -> None:
        clear_bundled_list_cache()
        self._tmp.cleanup()

    def _all_pages(self, page_size: int) -> list[BundledFilePage]:
        pages = [list_bundled_page(self.skill, page=1, page_size=page_size)]
        while pages[-1].truncated:
            pages.append(list_bundled_page(self.skill, page=len(pages) + 1, page_size=page_size))
        return pages

    def _assert_matches_reference(self, page_size: int) -> None:
        pages = self._all_pages(page_size)
        for number, page in enumerate(pages, start=1):
            self.assertEqual(page, _reference_page(self.skill, number, page_size))
        everything = [entry.path for page in pages for entry in page.entries]
        reference = [entry.path for entry in _reference_page(self.skill, 1, LIST_MAX_ENTRIES).entries]
        self.assertEqual(everything, reference)

    def test_cross_page_order_matches_reference_cold_and_cached(self) -> None:
        _age_tree(self.root)
        expected = ["a.md", "c.md", "doc0.md", "doc1.md", "doc2.md", "doc3.md", "b/SKILL.md", "b/x.md", "b/y/z.md"]
        self.assertEqual([entry.path for entry in list_bundled_files(self.skill)], expected)
        self.assertIn(self.key, _LISTING_CACHE)
        for page_size in (1, 2, 3, 4, 8, 9, 10, LIST_MAX_ENTRIES):
            self._assert_matches_reference(page_size)

    def test_page_boundaries(self) -> None:
        _age_tree(self.root)
        first, second, last = (list_bundled_page(self.skill, page=n, page_size=3) for n in (1, 2, 3))
        self.assertEqual((len(first.entries), first.truncated), (3, True))
        self.assertEqual((len(second.entries), second.truncated), (3, True))
        # 9 个文件刚好填满第 3 页：后面没有文件就不算截断。
        self.assertEqual((len(last.entries), last.truncated), (3, False))
        beyond = list_bundled_page(self.skill, page=4, page_size=3)
        self.assertEqual((beyond.entries, beyond.truncated), ([], False))
        self.assertEqual(list_bundled_page(self.skill, page=0, page_size=3), first)
        self.assertEqual(list_bundled_page(self.skill, page=-2, page_size=3), first)
        tiny = list_bundled_page(self.skill, page=2, page_size=0)
        self.assertEqual((tiny.page_size, [e.path for e in tiny.entries], tiny.truncated), (1, ["c.md"], True))
        self.assertEqual(list_bundled_page(self.skill, page_size=10_000).page_size, LIST_MAX_ENTRIES)
        for page, size in ((4, 3), (0, 3), (2, 0), (1, 10_000), (10, 1), (9, 1)):
            self.assertEqual(
                list_bundled_page(self.skill, page=page, page_size=size), _reference_page(self.skill, page, size)
            )

    def test_added_and_removed_files_invalidate_cache(self) -> None:
        _age_tree(self.root)
        list_bundled_files(self.skill)
        self.assertIn(self.key, _LISTING_CACHE)
        (self.root / "b" / "y" / "new.md").write_text("n", encoding="utf-8")
        self._assert_matches_reference(2)
        self.assertIn("b/y/new.md", [entry.path for entry in list_bundled_files(self.skill)])
        # 刚改过的目录 mtime 在「不入缓存」窗口内：本次结果现算、旧缓存被丢弃。
        self.assertNotIn(self.key, _LISTING_CACHE)
        _age_tree(self.root)
        list_bundled_files(self.skill)
        (self.root / "a.md").unlink()
        self._assert_matches_reference(3)
        self.assertNotIn("a.md", [entry.path for entry in list_bundled_files(self.skill)])

    def test_replaced_directory_with_same_mtime_invalidates_cache(self) -> None:
        _age_tree(self.root)
        list_bundled_files(self.skill)
        sub = self.root / "b" / "y"
        stamps = {path: os.stat(path).st_mtime_ns for path in (self.root / "b", sub)}
        sub.rename(self.root / "b" / "old")
        sub.mkdir()
        (sub / "other.md").write_text("o", encoding="utf-8")
        for path, stamp in stamps.items():
            os.utime(path, ns=(stamp, stamp))
        self._assert_matches_reference(2)
        self.assertIn("b/y/other.md", [entry.path for entry in list_bundled_files(self.skill)])

    def test_size_is_read_per_page_while_listing_stays_cached(self) -> None:
        _age_tree(self.root)
        list_bundled_files(self.skill)
        cached = _LISTING_CACHE[self.key]
        (self.root / "a.md").write_text("grown content", encoding="utf-8")
        sizes = {entry.path: entry.size for entry in list_bundled_files(self.skill)}
        self.assertEqual(sizes["a.md"], len("grown content"))
        self.assertIs(_LISTING_CACHE[self.key], cached)

    def test_freshly_changed_tree_is_listed_but_not_cached(self) -> None:
        self._assert_matches_reference(4)
        self.assertNotIn(self.key, _LISTING_CACHE)


if __name__ == "__main__":
    unittest.main()
