"""`status` 帧文案必须是 i18n 引用，而不是渲染好的中文。

sidecar 不知道 UI 语言，下发 "正在思考" 这类中文会让英文等界面直接显示中文。
前端 `StatusIndicator` 只翻译 `@i18n:` 前缀的文本，这里锁住前缀值和全部节点标签。
"""

from __future__ import annotations

import json
import unittest

from app.api.agent.sse import (
    SSE,
    STATUS_I18N_PREFIX,
    STATUS_TEXT_THINKING,
    sse_frame,
)
from app.api.agent.stream_event_policy import NODE_STATUS_LABELS, VISIBLE_CHAIN_NODES


class StreamStatusI18nTest(unittest.TestCase):
    def test_prefix_matches_frontend_contract(self) -> None:
        self.assertEqual(STATUS_I18N_PREFIX, "@i18n:")

    def test_every_node_label_is_i18n_reference(self) -> None:
        self.assertEqual(set(NODE_STATUS_LABELS), set(VISIBLE_CHAIN_NODES))
        for node, label in NODE_STATUS_LABELS.items():
            with self.subTest(node=node):
                self.assertTrue(label.startswith(STATUS_I18N_PREFIX), label)
                self.assertTrue(label.isascii(), label)

    def test_agent_node_uses_thinking_key(self) -> None:
        self.assertEqual(NODE_STATUS_LABELS["agent"], "@i18n:status.thinking")
        self.assertEqual(STATUS_TEXT_THINKING, NODE_STATUS_LABELS["agent"])

    def test_status_frame_carries_reference(self) -> None:
        frame = sse_frame(SSE.STATUS, text=STATUS_TEXT_THINKING)
        payload = json.loads(frame.removeprefix("data: ").strip())
        self.assertEqual(payload, {"type": SSE.STATUS, "text": "@i18n:status.thinking"})


if __name__ == "__main__":
    unittest.main()
