"""角色模型写入的目录校验：不在目录里的模型带 `MODEL_NOT_FOUND` 整笔拒绝。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.api.settings_models import (
    MODEL_NOT_FOUND,
    MODEL_POLICY_UNAVAILABLE,
    ModelConfigUpdate,
    validate_catalog_membership,
)
from app.api.settings_routes import update_models
from app.config import model_assignments

_CATALOG = "app.api.settings_routes._fetch_valid_model_keys"


class CatalogMembershipTests(unittest.TestCase):
    def test_listed_keys_pass(self) -> None:
        self.assertIsNone(validate_catalog_membership({"agent": "model-a"}, {"model-a", "model-b"}))

    def test_unlisted_key_is_model_not_found_and_not_retryable(self) -> None:
        rejection = validate_catalog_membership({"agent": "model-a", "planner": "model-gone"}, {"model-a"})

        assert rejection is not None
        self.assertEqual(rejection.code, MODEL_NOT_FOUND)
        self.assertIn("model-gone", rejection.error)
        self.assertIsNone(rejection.retryable)

    def test_empty_catalog_cannot_validate(self) -> None:
        rejection = validate_catalog_membership({"agent": "model-a"}, set())

        assert rejection is not None
        self.assertEqual(rejection.code, MODEL_POLICY_UNAVAILABLE)
        self.assertTrue(rejection.retryable)


class UpdateRouteCatalogTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        model_assignments.clear()

    def tearDown(self) -> None:
        model_assignments.clear()

    async def test_delisted_key_rejects_the_whole_patch_with_model_not_found(self) -> None:
        model_assignments.set("agent", "model-a")
        with patch(_CATALOG, new=AsyncMock(return_value={"model-a", "model-b"})):
            response = await update_models(ModelConfigUpdate(agent="model-b", planner="model-gone"))

        self.assertFalse(response.success)
        self.assertEqual(response.code, MODEL_NOT_FOUND)
        self.assertEqual(model_assignments.to_dict(), {"agent": "model-a"})

    async def test_clearing_a_delisted_slot_does_not_consult_the_catalog(self) -> None:
        model_assignments.set("agent", "model-a")
        model_assignments.set("planner", "model-gone")
        fetch_catalog = AsyncMock(return_value={"model-a"})
        with patch(_CATALOG, new=fetch_catalog):
            response = await update_models(ModelConfigUpdate(planner=None))

        self.assertTrue(response.success)
        self.assertEqual(model_assignments.to_dict(), {"agent": "model-a"})
        fetch_catalog.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
