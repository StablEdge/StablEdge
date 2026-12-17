"""`current_thread_id` ContextVar 的隔离与默认值单测。

关键不变量：

1. 默认值是 `None`（未 set 时 `get()` 返回 `None`，而不是抛 `LookupError`）。
2. 不同 asyncio task 通过 `asyncio.create_task` 各自 `set(...)` 时互不污染。
3. 父任务 set 的值能被子任务读到（`copy_context` 语义，与 LangGraph 子任务一致）。
4. `browser_scope()` 缺省回落 `current_thread_id`，`browser_scope_override` 成对复位，
   且并发子代理之间互不共享——浏览器会话按这个键分进程，共用即竞态。
"""

from __future__ import annotations

import asyncio
import unittest

from app.runtime.context import (
    browser_scope,
    browser_scope_override,
    current_plugin_bindings,
    current_stream_id,
    current_thread_id,
    current_turn_id,
    reset_agent_request_context,
    resolve_plugin_binding,
    set_agent_request_context,
)


class CurrentThreadIdContextVarTests(unittest.TestCase):
    def test_default_is_none(self) -> None:
        async def _inner() -> tuple[str | None, str | None, str | None]:
            return (
                current_thread_id.get(),
                current_turn_id.get(),
                current_stream_id.get(),
            )

        self.assertEqual(asyncio.run(_inner()), (None, None, None))
        self.assertIsNone(current_plugin_bindings.get())

    def test_request_context_reset_restores_previous_values(self) -> None:
        tokens = set_agent_request_context(
            thread_id="thread-a",
            turn_id="turn-a",
            stream_id="stream-a",
            plugin_bindings=[
                {
                    "instance_id": "instance-a",
                    "plugin_id": "plugin-a",
                    "plugin_version": "1.0.0",
                    "workspace_id": "workspace-a",
                    "snapshot_version": 7,
                    "skill_name": "update_card",
                },
                {
                    "instance_id": "instance-b",
                    "plugin_id": "plugin-b",
                    "plugin_version": "2.0.0",
                    "workspace_id": "workspace-b",
                    "snapshot_version": 3,
                    "skill_name": "plugin.plugin-b",
                },
            ],
        )
        self.assertEqual(current_thread_id.get(), "thread-a")
        self.assertEqual(current_turn_id.get(), "turn-a")
        self.assertEqual(current_stream_id.get(), "stream-a")
        # 缺省寻址命中 primary（首个）；按 instance_id 可寻址其余绑定；
        # 未签发的 instance_id 必须落空。
        self.assertEqual(resolve_plugin_binding(None)["instance_id"], "instance-a")
        self.assertEqual(resolve_plugin_binding("instance-b")["plugin_id"], "plugin-b")
        self.assertIsNone(resolve_plugin_binding("instance-forged"))
        reset_agent_request_context(tokens)
        self.assertIsNone(current_thread_id.get())
        self.assertIsNone(current_turn_id.get())
        self.assertIsNone(current_stream_id.get())
        self.assertIsNone(current_plugin_bindings.get())

    def test_plugin_bindings_are_isolated_between_tasks(self) -> None:
        async def _runner(instance_id: str) -> str | None:
            tokens = set_agent_request_context(
                thread_id=instance_id,
                turn_id=None,
                stream_id=None,
                plugin_bindings=[
                    {
                        "instance_id": instance_id,
                        "plugin_id": "plugin",
                        "plugin_version": "1.0.0",
                        "workspace_id": "workspace",
                        "snapshot_version": 1,
                        "skill_name": "act",
                    }
                ],
            )
            try:
                await asyncio.sleep(0)
                binding = resolve_plugin_binding(None)
                return binding["instance_id"] if binding else None
            finally:
                reset_agent_request_context(tokens)

        async def _gather() -> tuple[str | None, str | None]:
            return tuple(await asyncio.gather(_runner("instance-a"), _runner("instance-b")))

        self.assertEqual(asyncio.run(_gather()), ("instance-a", "instance-b"))

    def test_concurrent_tasks_do_not_pollute_each_other(self) -> None:
        async def _runner() -> tuple[str | None, str | None]:
            barrier = asyncio.Event()
            results: dict[str, str | None] = {}

            async def task_a() -> None:
                current_thread_id.set("thread-a")
                await barrier.wait()
                results["a"] = current_thread_id.get()

            async def task_b() -> None:
                current_thread_id.set("thread-b")
                await asyncio.sleep(0.01)
                results["b"] = current_thread_id.get()
                barrier.set()

            await asyncio.gather(task_a(), task_b())
            return results.get("a"), results.get("b")

        a, b = asyncio.run(_runner())
        self.assertEqual(a, "thread-a")
        self.assertEqual(b, "thread-b")

    def test_browser_scope_falls_back_to_the_thread_id(self) -> None:
        async def _runner() -> tuple[str, str]:
            current_thread_id.set("thread-a")
            outside = browser_scope()
            with browser_scope_override("subagent-w1"):
                inside = browser_scope()
            return outside, inside

        outside, inside = asyncio.run(_runner())
        self.assertEqual(outside, "thread-a")
        self.assertEqual(inside, "subagent-w1")

    def test_browser_scope_is_restored_even_when_the_block_raises(self) -> None:
        # 漏复位会让子代理跑完后父会话的浏览器调用继续落到子代理的会话上。
        async def _runner() -> str:
            current_thread_id.set("thread-a")
            with self.assertRaises(RuntimeError):
                with browser_scope_override("subagent-w1"):
                    raise RuntimeError("subagent blew up")
            return browser_scope()

        self.assertEqual(asyncio.run(_runner()), "thread-a")

    def test_concurrent_subagents_never_share_a_browser_scope(self) -> None:
        """并发 researcher 必须各自拿到自己的 scope。

        共用一个 scope 就是共用一个 Edge 会话：两边的 `open` 会互相把对方正在读的
        标签导航走。交错用 barrier 强制发生，避免"恰好串行跑过"的假阳性。
        """

        async def _runner() -> tuple[str | None, str | None]:
            current_thread_id.set("parent-thread")
            a_entered = asyncio.Event()
            results: dict[str, str] = {}

            async def researcher_a() -> None:
                with browser_scope_override("subagent-a"):
                    a_entered.set()
                    await asyncio.sleep(0.01)
                    results["a"] = browser_scope()

            async def researcher_b() -> None:
                await a_entered.wait()
                with browser_scope_override("subagent-b"):
                    results["b"] = browser_scope()

            await asyncio.gather(researcher_a(), researcher_b())
            return results.get("a"), results.get("b")

        a, b = asyncio.run(_runner())
        self.assertEqual(a, "subagent-a")
        self.assertEqual(b, "subagent-b")

    def test_child_task_inherits_parent_value(self) -> None:
        async def _runner() -> str | None:
            current_thread_id.set("parent-tid")

            async def child() -> str | None:
                return current_thread_id.get()

            return await asyncio.create_task(child())

        self.assertEqual(asyncio.run(_runner()), "parent-tid")


if __name__ == "__main__":
    unittest.main()
