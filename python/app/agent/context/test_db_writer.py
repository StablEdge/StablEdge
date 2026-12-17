"""诊断库后台写入：事件循环内入队不阻塞，读取排在已入队写入之后。"""

from __future__ import annotations

import asyncio
import threading
import unittest

from app.agent.context import db_writer


class DbWriterTest(unittest.TestCase):
    def test_write_runs_inline_without_event_loop(self) -> None:
        seen: list[str] = []
        db_writer.run_write(lambda: seen.append(threading.current_thread().name), label="t")
        self.assertEqual(seen, [threading.current_thread().name])

    def test_write_failure_is_swallowed(self) -> None:
        def boom() -> None:
            raise RuntimeError("disk full")

        db_writer.run_write(boom, label="t")

    def test_read_observes_writes_queued_from_event_loop(self) -> None:
        async def scenario() -> tuple[list[int], list[str]]:
            rows: list[int] = []
            threads: list[str] = []

            def write(value: int) -> None:
                threads.append(threading.current_thread().name)
                rows.append(value)

            for value in range(5):
                db_writer.run_write(lambda value=value: write(value), label="t")
            snapshot = await db_writer.run_read(lambda: list(rows))
            return snapshot, threads

        snapshot, threads = asyncio.run(scenario())
        self.assertEqual(snapshot, [0, 1, 2, 3, 4])
        self.assertTrue(all(name.startswith("diag-db") for name in threads))


if __name__ == "__main__":
    unittest.main()
