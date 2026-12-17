"""``detached_context`` / ``spawn_detached``：后台任务的环境 config 去掉回调与本轮运行期句柄，业务 contextvar 照旧。

子图脱开本轮事件总线由 ``eventbus`` 的测试锁（I7）。
"""

from __future__ import annotations

import asyncio
import contextvars
from typing import Any

from app.agent.services.unattended_policy import current_unattended
from app.primitives.config import current_tool_config
from app.runtime.context import current_fs_scope, current_thread_id
from app.runtime.detached_context import detached_context, spawn_detached, strip_callbacks

THREAD = "thread-detached"
FS_SCOPE = "scope-detached"
TASK_NAME = "detached-test"


def _turn_context(callbacks: object) -> contextvars.Context:
    context = contextvars.copy_context()
    context.run(current_thread_id.set, THREAD)
    context.run(current_fs_scope.set, FS_SCOPE)
    context.run(current_unattended.set, True)
    context.run(
        current_tool_config.set,
        {
            "callbacks": callbacks,
            "metadata": {"model_config": {"agent": "m"}},
            "tags": ["turn"],
            "configurable": {"thread_id": THREAD, "__pregel_send": print},
        },
    )
    return context


def test_detached_context_keeps_business_vars_and_drops_callbacks() -> None:
    callbacks = object()
    base = _turn_context(callbacks)
    detached = detached_context(base)

    assert detached.run(current_thread_id.get) == THREAD
    assert detached.run(current_fs_scope.get) == FS_SCOPE
    assert detached.run(current_unattended.get) is True
    config = detached.run(current_tool_config.get)
    assert config is not None
    assert "callbacks" not in config
    assert config["metadata"] == {"model_config": {"agent": "m"}}
    assert config["tags"] == ["turn"]
    assert config["configurable"] == {"thread_id": THREAD}
    original = base.run(current_tool_config.get)
    assert original is not None and original["callbacks"] is callbacks
    assert "__pregel_send" in original["configurable"]


def test_detached_context_without_turn_config_is_plain_copy() -> None:
    def _outside_turn() -> contextvars.Context:
        current_thread_id.set(THREAD)
        return detached_context()

    detached = contextvars.copy_context().run(_outside_turn)
    assert detached.run(current_tool_config.get) is None
    assert detached.run(current_thread_id.get) == THREAD


def test_strip_callbacks_returns_copy_without_callbacks() -> None:
    config: Any = {"callbacks": object(), "metadata": {"k": 1}}
    stripped = strip_callbacks(config)
    assert stripped == {"metadata": {"k": 1}}
    assert "callbacks" in config


def test_spawn_detached_names_task_and_uses_given_base() -> None:
    async def _read() -> tuple[str | None, object]:
        return current_thread_id.get(), current_tool_config.get()

    async def _main() -> tuple[str, tuple[str | None, object]]:
        task = spawn_detached(_read(), name=TASK_NAME, context=_turn_context(object()))
        return task.get_name(), await task

    name, (thread_id, config) = asyncio.run(_main())
    assert name == TASK_NAME
    assert thread_id == THREAD
    assert isinstance(config, dict) and "callbacks" not in config
