"""`/api/v1/settings/fallback-models` 契约：整表替换、拒绝非具体 key、长度上限。"""

from __future__ import annotations

import unittest

from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.agent.model_failover import fallback_chain_store
from app.agent.model_failover_constants import MAX_FALLBACK_CHAIN_LENGTH
from app.api.model_failover_routes import FallbackModels, get_fallback_models, update_fallback_models
from app.api.transport import as_pipe_request


class FallbackModelsRouteTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._orig = fallback_chain_store.get()
        fallback_chain_store.set([])

    def tearDown(self) -> None:
        fallback_chain_store.set(self._orig)

    async def test_put_then_get_round_trips_ordered_chain(self) -> None:
        resp = await update_fallback_models(FallbackModels(models=["b", "a", "b"]))
        self.assertTrue(resp.success)
        self.assertEqual(resp.data.models, ["b", "a"])
        got = await get_fallback_models()
        self.assertEqual(got.data.models, ["b", "a"])

    async def test_rejects_auto_without_partial_write(self) -> None:
        fallback_chain_store.set(["keep"])
        resp = await update_fallback_models(FallbackModels(models=["x", "auto"]))
        self.assertFalse(resp.success)
        self.assertEqual(fallback_chain_store.get(), ["keep"])

    async def test_empty_list_clears_chain(self) -> None:
        fallback_chain_store.set(["a"])
        resp = await update_fallback_models(FallbackModels(models=[]))
        self.assertEqual(resp.data.models, [])

    def test_length_limit_is_enforced_by_schema(self) -> None:
        with self.assertRaises(ValidationError):
            FallbackModels(models=[f"m{i}" for i in range(MAX_FALLBACK_CHAIN_LENGTH + 1)])

    def test_route_is_mounted_under_settings_domain(self) -> None:
        from app.main import app

        # sidecar 只认宿主私有管道：把请求包成经管道进来的，鉴权本身不关。
        client = TestClient(as_pipe_request(app, internal=True))
        resp = client.put("/api/v1/settings/fallback-models", json={"models": ["m1"]})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"success": True, "data": {"models": ["m1"]}})


if __name__ == "__main__":
    unittest.main()
