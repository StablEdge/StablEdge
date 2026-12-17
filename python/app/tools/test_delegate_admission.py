"""排队等名额：检查之后、开始等之前让出的名额不能漏掉叫醒（LG 全量 A6）。

漏掉时排队的人要干等一个重检间隔（``SUBAGENT_QUEUE_RECHECK_SECONDS``）才补进来。
"""

from __future__ import annotations

import asyncio
import unittest

from app.tools import delegate_admission as admission
from app.tools.delegate_constants import SUBAGENT_QUEUE_RECHECK_SECONDS

THREAD = "thread-admission"
KEY = "queued"
MAX_WAIT_SECONDS = 60.0
#: 远小于重检间隔：漏掉叫醒就会超时。
WAKE_TIMEOUT_SECONDS = 1.0


class WaitTurnWakeupTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        admission.reset_for_tests()

    def tearDown(self) -> None:
        admission.reset_for_tests()

    async def test_slot_freed_while_reporting_position_is_not_lost(self) -> None:
        self.assertLess(WAKE_TIMEOUT_SECONDS, SUBAGENT_QUEUE_RECHECK_SECONDS)
        free = False

        async def on_position(_position: int) -> None:
            nonlocal free
            # 汇报排位要 await（外发事件）；这期间别的派发失败、还回了名额。
            await asyncio.sleep(0)
            free = True
            admission.slot_freed(THREAD)
            await asyncio.sleep(0)

        admitted = await asyncio.wait_for(
            admission.wait_turn(THREAD, admission.KIND_BACKGROUND, KEY, lambda: free, on_position, MAX_WAIT_SECONDS),
            WAKE_TIMEOUT_SECONDS,
        )
        self.assertTrue(admitted)
        self.assertEqual(admission.queue_length(THREAD, admission.KIND_BACKGROUND), 0)
