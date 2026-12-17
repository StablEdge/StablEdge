"""模型请求记录的容量上限：超限删最旧的线程目录，当前线程保留。"""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from app.llm.proxy import capture_retention
from app.llm.proxy.capture_retention import maybe_prune, prune_captures, reset_throttle
from app.llm.proxy.context_dump import dump_full_context


def _thread(root: Path, name: str, size: int, mtime: float) -> Path:
    path = root / name
    path.mkdir()
    (path / "round-0001.json").write_bytes(b"x" * size)
    os.utime(path, (mtime, mtime))
    return path


class CaptureRetentionTests(unittest.TestCase):
    def setUp(self) -> None:
        reset_throttle()

    def test_under_limits_keeps_everything(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _thread(root, "a", 10, 100)
            _thread(root, "b", 10, 200)
            result = prune_captures(root, None, max_bytes=20, max_threads=2)
            self.assertEqual(result.removed, 0)
            self.assertEqual(result.remaining_bytes, 20)
            self.assertTrue((root / "a").is_dir() and (root / "b").is_dir())

    def test_bytes_over_limit_removes_oldest_first(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _thread(root, "old", 10, 100)
            _thread(root, "mid", 10, 200)
            _thread(root, "new", 10, 300)
            result = prune_captures(root, None, max_bytes=20, max_threads=10)
            self.assertEqual((result.removed, result.freed_bytes, result.remaining_bytes), (1, 10, 20))
            self.assertFalse((root / "old").exists())
            self.assertTrue((root / "mid").is_dir() and (root / "new").is_dir())

    def test_thread_count_over_limit(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for index, name in enumerate(["t1", "t2", "t3", "t4"]):
                _thread(root, name, 1, 100 + index)
            result = prune_captures(root, None, max_bytes=1000, max_threads=2)
            self.assertEqual(result.removed, 2)
            self.assertEqual(sorted(p.name for p in root.iterdir()), ["t3", "t4"])

    def test_current_thread_is_never_removed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            current = _thread(root, "current", 50, 100)
            _thread(root, "other", 5, 200)
            result = prune_captures(root, current, max_bytes=10, max_threads=10)
            self.assertEqual(result.removed, 1)
            self.assertTrue(current.is_dir())
            self.assertFalse((root / "other").exists())

    def test_loose_files_are_left_alone(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "README.txt").write_text("keep")
            _thread(root, "a", 10, 100)
            prune_captures(root, None, max_bytes=0, max_threads=0)
            self.assertTrue((root / "README.txt").is_file())
            self.assertFalse((root / "a").exists())

    def test_missing_directory_is_noop(self) -> None:
        result = prune_captures(Path(tempfile.gettempdir()) / "stabledge-no-such-captures", None)
        self.assertEqual(result.removed, 0)

    def test_maybe_prune_is_throttled(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.assertIsNotNone(maybe_prune(root, None))
            self.assertIsNone(maybe_prune(root, None))
            reset_throttle()
            self.assertIsNotNone(maybe_prune(root, None))

    def test_dump_prunes_older_threads(self) -> None:
        original = capture_retention.MAX_CAPTURE_THREADS
        capture_retention.MAX_CAPTURE_THREADS = 1
        try:
            with tempfile.TemporaryDirectory() as td:
                root = Path(td)
                _thread(root, "stale", 1, 100)
                payload = {"conversation_id": "fresh", "messages": [{"role": "user", "content": "hi"}]}
                out = dump_full_context(root, payload, url="u", stream=False)
                self.assertIsNotNone(out)
                self.assertFalse((root / "stale").exists())
                self.assertTrue((root / "fresh" / "round-0001.json").is_file())
        finally:
            capture_retention.MAX_CAPTURE_THREADS = original


if __name__ == "__main__":
    unittest.main()
