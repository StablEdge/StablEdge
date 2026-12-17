"""Task graph RPC 工具的成功、未知应答与超时边界。"""

from __future__ import annotations

import asyncio
import json
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from app.task_builder import constants as task_builder_constants
from app.tools import task_graph_tools


class TaskGraphToolsTests(unittest.IsolatedAsyncioTestCase):
    async def test_dispatch_waits_for_matching_result(self) -> None:
        emitted: dict = {}

        async def capture(_name: str, payload: dict, **_kwargs) -> None:
            emitted.update(payload)

        with patch.object(task_graph_tools, "dispatch", new=AsyncMock(side_effect=capture)):
            pending = asyncio.create_task(task_graph_tools._dispatch_operation("graph_snapshot", {}))
            for _ in range(20):
                if emitted:
                    break
                await asyncio.sleep(0)
            found = task_graph_tools.submit_task_graph_result(
                emitted["operation_id"],
                success=True,
                result={"nodes": []},
            )
            response = json.loads(await pending)

        self.assertTrue(found)
        self.assertTrue(response["success"])
        self.assertEqual(response["result"], {"nodes": []})

    def test_unknown_result_is_rejected(self) -> None:
        self.assertFalse(task_graph_tools.submit_task_graph_result("missing", success=True))

    async def test_timeout_returns_structured_error(self) -> None:
        with (
            patch.object(task_graph_tools, "dispatch", new=AsyncMock()),
            patch.object(task_graph_tools, "TASK_GRAPH_OPERATION_TIMEOUT_SECONDS", 0),
        ):
            response = json.loads(await task_graph_tools._dispatch_operation("graph_snapshot", {}))
        self.assertFalse(response["success"])
        self.assertIn("timed out", response["error"])

    async def test_graph_add_node_ainvoke_preserves_node_config(self) -> None:
        emitted: dict = {}

        async def capture(_name: str, payload: dict, **_kwargs) -> None:
            emitted.update(payload)

        with patch.object(
            task_graph_tools,
            "dispatch",
            new=AsyncMock(side_effect=capture),
        ):
            pending = asyncio.create_task(
                task_graph_tools.graph_add_node.ainvoke(
                    {
                        "node_type": "script",
                        "node_config": {"sourceDraft": "print('ok')"},
                    },
                    config={"metadata": {"thread_id": "builder-1"}},
                )
            )
            for _ in range(20):
                if emitted:
                    break
                await asyncio.sleep(0)
            task_graph_tools.submit_task_graph_result(
                emitted["operation_id"],
                success=True,
                result={"nodeId": "script_1"},
            )
            response = json.loads(await pending)

        self.assertTrue(response["success"])
        self.assertEqual(
            emitted["arguments"],
            {
                "node_type": "script",
                "config": {"sourceDraft": "print('ok')"},
                "after": None,
            },
        )

    def test_graph_add_node_schema_avoids_reserved_config_name(self) -> None:
        schema = task_graph_tools.graph_add_node.args_schema.model_json_schema()
        self.assertIn("node_config", schema["properties"])
        self.assertNotIn("config", schema["properties"])

    def test_graph_operation_constants_match_frontend_contract(self) -> None:
        frontend = (Path(__file__).resolve().parents[3] / "src/features/task/constants.ts").read_text(encoding="utf-8")
        operations = {value for name, value in vars(task_builder_constants).items() if name.startswith("OP_GRAPH_")}
        self.assertEqual(len(operations), 9)
        for operation in operations:
            self.assertIn(f'"{operation}"', frontend)


if __name__ == "__main__":
    unittest.main()
