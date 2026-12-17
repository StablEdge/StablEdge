"""设置页角色模型指派的 wire 形态与按槽位的思考强度。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent.model_slots import MODEL_ROLE_SLOTS
from app.api.settings_models import (
    EFFORTS_FIELD,
    MAX_EFFORT_ID_CHARS,
    ModelAssignments,
    ModelConfigUpdate,
)
from app.api.settings_routes import get_models, update_models
from app.config import model_assignments

_CATALOG = "app.api.settings_routes._fetch_valid_model_keys"


class ModelSlotWireShapeTests(unittest.TestCase):
    """槽位真源（`model_slots`）与两个 wire 模型必须逐字一致（外加并列的 `efforts` 表）。

    Pydantic 需要静态字段声明，没法从 `MODEL_ROLE_SLOTS` 生成，所以只能用测试锁：
    在真源加了槽却漏改 wire 模型时，该槽的 PUT 会被 Pydantic 静默丢掉（`extra` 默认
    ignore），前端配了没反应且无任何报错——正是这条测试要拦的。
    """

    def test_update_wire_shape_matches_model_role_slots(self) -> None:
        self.assertEqual(set(ModelConfigUpdate.model_fields), {*MODEL_ROLE_SLOTS, EFFORTS_FIELD})

    def test_response_wire_shape_matches_model_role_slots(self) -> None:
        self.assertEqual(set(ModelAssignments.model_fields), {*MODEL_ROLE_SLOTS, EFFORTS_FIELD})


class SlotEffortPatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        model_assignments.clear()

    def tearDown(self) -> None:
        model_assignments.clear()

    async def _put(self, req: ModelConfigUpdate):
        with patch(_CATALOG, new=AsyncMock(return_value={"model-a", "model-b"})):
            return await update_models(req)

    async def test_two_slots_on_the_same_model_keep_their_own_effort(self) -> None:
        response = await self._put(
            ModelConfigUpdate(planner="model-a", critic="model-a", efforts={"planner": "high", "critic": "low"})
        )

        self.assertTrue(response.success)
        self.assertEqual(response.data.efforts, {"planner": "high", "critic": "low"})

        response = await self._put(ModelConfigUpdate(efforts={"critic": "medium"}))
        self.assertEqual(response.data.efforts, {"planner": "high", "critic": "medium"})

    async def test_omitted_efforts_are_preserved_and_null_clears_one_slot(self) -> None:
        await self._put(ModelConfigUpdate(agent="model-a", planner="model-b", efforts={"agent": "x", "planner": "y"}))

        response = await self._put(ModelConfigUpdate(planner="model-a"))
        self.assertEqual(response.data.efforts, {"agent": "x", "planner": "y"})

        response = await self._put(ModelConfigUpdate(efforts={"planner": None, "agent": "  "}))
        self.assertEqual(response.data.efforts, {})
        self.assertEqual((await get_models()).data.efforts, {})

    async def test_clearing_a_slot_drops_its_effort_for_good(self) -> None:
        await self._put(ModelConfigUpdate(agent="model-a", planner="model-b", efforts={"planner": "high"}))

        response = await self._put(ModelConfigUpdate(planner=None, efforts={"planner": "low"}))
        self.assertEqual(response.data.efforts, {})

        response = await self._put(ModelConfigUpdate(planner="model-b"))
        self.assertEqual(response.data.efforts, {})

    async def test_effort_without_a_model_is_not_reported(self) -> None:
        response = await self._put(ModelConfigUpdate(efforts={"vision": "high"}))

        self.assertTrue(response.success)
        self.assertEqual(response.data.efforts, {})

    async def test_unknown_slot_or_overlong_id_rejects_the_whole_patch(self) -> None:
        await self._put(ModelConfigUpdate(agent="model-a", efforts={"agent": "x"}))
        for efforts in ({"nope": "high"}, {"agent": "e" * (MAX_EFFORT_ID_CHARS + 1)}):
            with self.subTest(efforts=efforts):
                response = await self._put(ModelConfigUpdate(planner="model-b", efforts=efforts))
                self.assertFalse(response.success)
                self.assertEqual(model_assignments.to_dict(), {"agent": "model-a"})
                self.assertEqual(model_assignments.efforts(), {"agent": "x"})


if __name__ == "__main__":
    unittest.main()
