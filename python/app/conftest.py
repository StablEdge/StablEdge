"""全局测试夹具。

子代理 run 开跑 / 结束时会向宿主登记运行占用（``delegate_branch.register_activity``）。测试里没有宿主，
``rust_security_url`` 指向 ``127.0.0.1:0``，Windows 上每次连接失败要等约 2 秒；这里把这两个网关调用换成空操作。
要测登记本身的用例会自己 patch ``delegate_branch._proxy``，不经过这两个类方法，不受影响。
空闲实例落库（``subagent_runtime.idle_store``）同理：``subagent_idle`` 默认空操作（库里查不到），
要测落库的用例自己 patch ``idle_store._post``。
外部任务执行封顶（Q315，``issues_gate.exec_cap._post``）默认回「放行」：没有宿主时它会按拒绝处理；
要测封顶的用例（``issues_gate/test_exec_cap.py``）自己再 patch 同一个函数。工具列表的批量判定（Q-49，
``issues_gate.batch._post_batch``）同理默认逐项回「放行」，要测列表层的用例自己再 patch 它。
进程内的 cache_epoch 账本（``cache_epoch_ledger``）每个用例前后清空：它按会话 ID 只增不减，不清会把上一个用例
发出的 epoch 带进下一个同名 thread 的用例。
``image_roots_in_temp`` 仅供显式引用：把系统临时目录当作宿主下发的对话根，让写在 tmp 下的图片
通过 Q161⑧ 的图片读取根目录守卫；根外拒绝的用例见 ``test_image_path_guard.py``。
"""

from __future__ import annotations

import tempfile
from collections.abc import Iterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.context.cache_epoch_ledger import reset_epoch_ledger
from app.config import config
from app.issues_gate import batch, exec_cap
from app.issues_gate.constants import FIELD_ALLOWED
from app.issues_gate.transport_constants import FIELD_RESULTS
from app.security_proxy import RustSecurityProxy


def _allow_all(_thread_id: str, actions: list[str]) -> dict[str, Any]:
    return {FIELD_RESULTS: {action: {FIELD_ALLOWED: True} for action in actions}}


@pytest.fixture(autouse=True)
def _no_host_activity_registry() -> Iterator[None]:
    with (
        patch.object(RustSecurityProxy, "subagent_activity_register", new=AsyncMock(return_value={})),
        patch.object(RustSecurityProxy, "subagent_activity_unregister", new=AsyncMock(return_value={})),
        patch.object(RustSecurityProxy, "subagent_idle", new=AsyncMock(return_value={})),
        patch.object(exec_cap, "_post", new=AsyncMock(return_value={FIELD_ALLOWED: True})),
        patch.object(batch, "_post_batch", new=AsyncMock(side_effect=_allow_all)),
    ):
        yield


@pytest.fixture(autouse=True)
def _isolated_epoch_ledger() -> Iterator[None]:
    reset_epoch_ledger()
    yield
    reset_epoch_ledger()


@pytest.fixture
def image_roots_in_temp() -> Iterator[None]:
    saved = config.conversations_dir
    config.conversations_dir = tempfile.gettempdir()
    try:
        yield
    finally:
        config.conversations_dir = saved
