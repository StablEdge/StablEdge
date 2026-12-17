"""兜底优先候选（后继 / 同名 / 对话兜底槽）与额度用尽短时排除表。"""

from __future__ import annotations

import unittest
from unittest.mock import patch

from app.agent import model_failover_hints
from app.agent.model_failover_constants import QUOTA_EXHAUSTED_EXCLUDE_SECONDS
from app.agent.model_failover_hints import QuotaExclusions, preferred_fallbacks, same_name_model
from app.llm.model_catalog import CatalogModel, CatalogSnapshot
from app.llm.model_successors import ModelNameMemory


def _catalog(*models: tuple[str, str], successors: dict[str, str] | None = None) -> CatalogSnapshot:
    return CatalogSnapshot(
        models=tuple(CatalogModel(key=key, name=name) for key, name in models),
        successors=dict(successors or {}),
    )


class PreferredFallbackTests(unittest.TestCase):
    def test_same_name_uses_remembered_name_when_delisted(self) -> None:
        catalog = _catalog(("x", "Other"), ("twin", " FAMILY one "), ("twin2", "family one"))
        self.assertEqual(same_name_model("gone", catalog, remembered_name="Family One"), "twin")
        self.assertEqual(same_name_model("gone", catalog), "")

    def test_order_and_dedupe(self) -> None:
        memory = ModelNameMemory()
        memory.remember([("gone", "Same")])
        catalog = _catalog(("succ", "S"), ("twin", "same"), ("slot", "Slot"), successors={"gone": "succ"})
        with patch.object(model_failover_hints, "model_name_memory", memory):
            self.assertEqual(preferred_fallbacks("gone", catalog, "slot"), ["succ", "twin", "slot"])
            # 兜底槽与后继相同只出现一次；兜底槽不在目录里时不给。
            self.assertEqual(preferred_fallbacks("gone", catalog, "succ"), ["succ", "twin"])
            self.assertEqual(preferred_fallbacks("gone", catalog, "missing"), ["succ", "twin"])

    def test_agent_slot_kept_when_catalog_unknown(self) -> None:
        with patch.object(model_failover_hints, "model_name_memory", ModelNameMemory()):
            self.assertEqual(preferred_fallbacks("gone", CatalogSnapshot(), "slot"), ["slot"])
            self.assertEqual(preferred_fallbacks("slot", CatalogSnapshot(), "slot"), [])


class QuotaExclusionsTests(unittest.TestCase):
    def test_entries_expire_after_ttl(self) -> None:
        now = [100.0]
        table = QuotaExclusions(clock=lambda: now[0])
        table.add("m")
        self.assertEqual(table.active(), {"m"})
        now[0] += QUOTA_EXHAUSTED_EXCLUDE_SECONDS - 1
        self.assertEqual(table.active(), {"m"})
        now[0] += 1
        self.assertEqual(table.active(), set())

    def test_capped_drops_earliest_expiry(self) -> None:
        now = [0.0]
        table = QuotaExclusions(max_entries=2, clock=lambda: now[0])
        for key in ("a", "b", "c"):
            table.add(key)
            now[0] += 1
        self.assertEqual(table.active(), {"b", "c"})


if __name__ == "__main__":
    unittest.main()
