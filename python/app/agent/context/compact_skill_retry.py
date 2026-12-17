"""独立摘要请求被 DAB 拒收 Skill 结果（Q279-S6）时换占位重发。

主请求的做法见 ``agent_node_invoke._send_withholding_skill_results``；这里只处理压缩摘要的独立请求。
主前缀路径（``compact_main_prefix``）不另做：它被拒后会吞掉异常、退回独立请求，退回后就走这里。

只改发出去的摘要请求，不改 graph state、不发 withheld 帧：被拒的结果在随后的主请求里会被
Q279 主路径替换，并由那条路径写回 state 与前端。
"""

from __future__ import annotations

import dataclasses
import logging
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any

from app.agent.skill_result_constants import SKILL_RESULT_RETRY_LIMIT
from app.agent.skill_result_retry import rejected_skill_result_ids, withhold_skill_results

if TYPE_CHECKING:  # compact_summary 反过来 import 本模块
    from app.agent.context.compact_summary import SummaryInput

logger = logging.getLogger(__name__)


async def send_withholding_skill_results(inp: SummaryInput, send: Callable[[SummaryInput], Awaitable[Any]]) -> Any:
    """发独立摘要请求；被拒且能在 ``inp.prep`` 里换到占位时，按新 prep 重组请求重发，最多 ``SKILL_RESULT_RETRY_LIMIT`` 次。

    *send* 每次都按传入的 input 重新组装消息并现算 cache snapshot / decision，所以重发无需另推 epoch。
    取不到 id、没有实际替换、或次数用完仍被拒时原样抛出，交给压缩失败路径（同步降级 / 后台熔断计数）。
    """
    retries = 0
    while True:
        try:
            return await send(inp)
        except Exception as exc:
            ids = rejected_skill_result_ids(exc)
            if not ids or retries >= SKILL_RESULT_RETRY_LIMIT:
                raise
            prep, replaced = withhold_skill_results(inp.prep, ids)
            if not replaced:
                raise
            retries += 1
            logger.warning(
                "DAB rejected %d skill result(s) in compaction summary; withheld %d and resending (%d/%d)",
                len(ids),
                len(replaced),
                retries,
                SKILL_RESULT_RETRY_LIMIT,
            )
            inp = dataclasses.replace(inp, prep=prep)
