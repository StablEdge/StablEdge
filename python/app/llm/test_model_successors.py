"""`model_successors` 解析、显示名记忆与目录快照。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.llm import model_catalog
from app.llm.model_successors import ModelNameMemory, normalize_display_name, parse_model_successors


class ParseModelSuccessorsTests(unittest.TestCase):
    def test_missing_null_and_empty_mean_no_declaration(self) -> None:
        for raw in (None, [], {}, "x"):
            with self.subTest(raw=raw):
                self.assertEqual(parse_model_successors(raw, ["a"]), {})

    def test_keeps_one_hop_and_drops_invalid_entries(self) -> None:
        raw = [
            {"from_model_key": "old", "to_model_key": "new"},
            {"from_model_key": "self", "to_model_key": "self"},
            {"from_model_key": "gone", "to_model_key": "not-visible"},
            {"from_model_key": "blank", "to_model_key": ""},
            {"from_model_key": "", "to_model_key": "new"},
            {"from_model_key": "old", "to_model_key": "other"},
            "garbage",
            {"from_model_key": "new", "to_model_key": "other"},
        ]
        parsed = parse_model_successors(raw, ["new", "other", "self"])
        # 只跟 1 跳：old → new，不顺着 new → other 再走。同一个 from 只认第一条。
        self.assertEqual(parsed, {"old": "new", "new": "other"})

    def test_normalize_display_name(self) -> None:
        self.assertEqual(normalize_display_name("  Model X "), normalize_display_name("model x"))


class ModelNameMemoryTests(unittest.TestCase):
    def test_remembers_latest_name_and_caps_entries(self) -> None:
        memory = ModelNameMemory(max_entries=2)
        memory.remember([("a", "A"), ("b", "B")])
        memory.remember([("a", "A2"), ("c", "C")])
        self.assertEqual(memory.name_of("a"), "A2")
        self.assertEqual(memory.name_of("b"), "")
        self.assertEqual(memory.name_of("c"), "C")


class CatalogSnapshotTests(unittest.IsolatedAsyncioTestCase):
    async def test_snapshot_parses_successors_and_remembers_names(self) -> None:
        payload = {
            "models": [{"model_key": "new", "display_name": "New"}, {"model_key": "auto"}, "bad"],
            "model_successors": [{"from_model_key": "old", "to_model_key": "new"}],
        }
        memory = ModelNameMemory()
        with (
            patch.object(model_catalog, "_catalog_payload", AsyncMock(return_value=payload)),
            patch.object(model_catalog, "model_name_memory", memory),
        ):
            snapshot = await model_catalog.catalog_snapshot()
        self.assertEqual([m.key for m in snapshot.models], ["new"])
        self.assertEqual(snapshot.successors, {"old": "new"})
        self.assertEqual(memory.name_of("new"), "New")

    async def test_old_backend_without_field_has_no_successors(self) -> None:
        payload = {"models": [{"model_key": "a", "display_name": "A"}]}
        with patch.object(model_catalog, "_catalog_payload", AsyncMock(return_value=payload)):
            snapshot = await model_catalog.catalog_snapshot()
        self.assertEqual(snapshot.successors, {})
        self.assertEqual(snapshot.keys, {"a"})

    async def test_fetch_failure_gives_empty_snapshot(self) -> None:
        with patch.object(model_catalog, "_catalog_payload", AsyncMock(return_value={})):
            snapshot = await model_catalog.catalog_snapshot()
        self.assertEqual((snapshot.models, snapshot.successors), ((), {}))


if __name__ == "__main__":
    unittest.main()
