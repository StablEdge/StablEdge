"""`/model-keys`：keys 形状不变，另原样透传 DAB 目录项 `models`（终端版 `models.list` 用）。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.api.settings_routes import get_model_keys

_CATALOG_ITEMS = "app.llm.model_catalog._catalog_items"


class ModelKeysRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_keys_sorted_and_raw_items_passed_through(self) -> None:
        items = [
            {
                "model_key": "m-b",
                "display_name": "B",
                "thinking_efforts": [{"id": "high", "display_name": "高"}],
                "capabilities": {"context_window_tokens": 1000, "is_multimodal": True},
            },
            {"model_key": "m-a", "display_name": "A", "group": "g1"},
        ]
        with patch(_CATALOG_ITEMS, AsyncMock(return_value=items)):
            response = await get_model_keys()

        self.assertEqual(response.data.keys, ["m-a", "m-b"])
        self.assertEqual(response.data.models, items)

    async def test_unreachable_catalog_gives_empty_keys_and_models(self) -> None:
        with patch(_CATALOG_ITEMS, AsyncMock(return_value=[])):
            response = await get_model_keys()

        self.assertEqual(response.data.keys, [])
        self.assertEqual(response.data.models, [])


if __name__ == "__main__":
    unittest.main()
