from __future__ import annotations

import asyncio
import unittest

from app.llm.proxy.context import (
    current_skill_catalog_hint,
    note_skill_catalog_revision,
    peek_skill_catalog_revision,
    reset_llm_request_context,
    set_llm_request_context,
)


class SkillCatalogHintTests(unittest.TestCase):
    def test_hint_is_ignored_outside_a_request_context(self) -> None:
        note_skill_catalog_revision(5)
        self.assertIsNone(peek_skill_catalog_revision())

    def test_hint_keeps_the_maximum_and_drops_invalid_values(self) -> None:
        tokens = set_llm_request_context(conversation_id="t", quota_request_id=None, cache_epoch=1, capability=False)
        try:
            self.assertIsNone(peek_skill_catalog_revision())
            for value in (3, "7", True, -1, 0, 2.5, None, 5, 4):
                note_skill_catalog_revision(value)
            self.assertEqual(peek_skill_catalog_revision(), 5)
        finally:
            reset_llm_request_context(tokens)
        self.assertIsNone(current_skill_catalog_hint.get())

    def test_child_task_writes_are_visible_to_the_request(self) -> None:
        """LLM 流跑在子任务里；容器对象按引用复制，写入必须能被请求收尾读到。"""

        async def scenario() -> int | None:
            tokens = set_llm_request_context(
                conversation_id="t", quota_request_id=None, cache_epoch=1, capability=False
            )
            try:
                await asyncio.create_task(_note(9))
                return peek_skill_catalog_revision()
            finally:
                reset_llm_request_context(tokens)

        async def _note(value: int) -> None:
            note_skill_catalog_revision(value)

        self.assertEqual(asyncio.run(scenario()), 9)


if __name__ == "__main__":
    unittest.main()
