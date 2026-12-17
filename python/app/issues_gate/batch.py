"""工具列表的批量判定（Q-49 Q2-D）：一次问齐本会话的间接执行动作与执行封顶类别。

宿主 ``/secure/issue/exec-gates`` 只开一次任务库、只拿一次读锁，每一项的回包与逐条 ``exec-gate`` 相同。
这里只负责问和兜底，不做任何推断：

- 问不到（连不上、读超时、非 2xx）、回包不认识、回包缺项：整批按拒绝处理，不放行；
- 只有 ``allowed`` 恰为 ``True`` 的项才放行；
- 读超时或任一项「任务库忙」时整批重试 1 次（:mod:`app.issues_gate.transport`）。
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from typing import Any

from app.config import config
from app.issues_gate import transport
from app.issues_gate.constants import EXEC_GATE_TIMEOUT_SECONDS, FIELD_ALLOWED
from app.issues_gate.transport_constants import EXEC_GATES_ROUTE, FIELD_ACTIONS, FIELD_RESULTS
from app.security_proxy.compat import loopback_client

logger = logging.getLogger(__name__)

#: 日志里标明这是批量询问（只记动作，不记 thread）。
_WHAT_PREFIX = "batch:"


async def _post_batch(thread_id: str, actions: list[str]) -> Any:
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{EXEC_GATES_ROUTE}",
            json={"thread_id": thread_id, FIELD_ACTIONS: actions},
            timeout=EXEC_GATE_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise RuntimeError(f"HTTP {resp.status_code}")
    return resp.json()


def _results(reply: Any) -> Mapping[str, Any] | None:
    if not isinstance(reply, dict):
        return None
    results = reply.get(FIELD_RESULTS)
    return results if isinstance(results, dict) else None


def any_busy(reply: Any) -> bool:
    """批量回包里有没有「任务库忙」的项：有就整批重试。"""
    results = _results(reply)
    return results is not None and any(transport.is_busy_reply(item) for item in results.values())


def _allowed(item: Any) -> bool:
    return isinstance(item, dict) and item.get(FIELD_ALLOWED) is True


async def denied_actions(thread_id: str, actions: Iterable[str]) -> set[str]:
    """问宿主这些动作哪些不放行；问不到、回包不认识或缺项时全部按不放行。"""
    wanted = sorted(set(actions))
    if not wanted:
        return set()
    what = _WHAT_PREFIX + ",".join(wanted)
    asked = await transport.ask(lambda: _post_batch(thread_id, wanted), what, busy=any_busy)
    if asked.failure is not None:
        logger.warning(
            "issues exec-gates unreachable actions=%s failure=%s error=%s", wanted, asked.failure, asked.error
        )
        return set(wanted)
    results = _results(asked.reply)
    if results is None or any(action not in results for action in wanted):
        logger.warning("issues exec-gates unrecognized or incomplete reply actions=%s", wanted)
        return set(wanted)
    return {action for action in wanted if not _allowed(results[action])}
