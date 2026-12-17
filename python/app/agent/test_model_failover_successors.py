"""兜底切换的统一回退顺序：后继 → 同名 → 对话兜底槽 → 兜底链；模型不可用且无候选时以稳定码结束；
额度用尽进短时排除表。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent import model_failover
from app.agent.model_failover import failover_attempts, invoke_with_failover
from app.agent.model_failover_constants import (
    CODE_MODEL_UNAVAILABLE_NO_FALLBACK,
    FAILOVER_REASON_MODEL_UNAVAILABLE,
    FAILOVER_REASON_QUOTA_EXHAUSTED,
    MAX_MODEL_FAILOVERS,
)
from app.agent.model_failover_hints import quota_exclusions
from app.llm.model_catalog import CatalogModel, CatalogSnapshot
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo


def _http(status: int, code: str) -> BackendProxyHttpError:
    return BackendProxyHttpError(
        UpstreamErrorInfo(status=status, category="x", detail="d", code=code, request_id="req-1")
    )


def _catalog(*models: tuple[str, str], successors: dict[str, str] | None = None) -> CatalogSnapshot:
    return CatalogSnapshot(
        models=tuple(CatalogModel(key=key, name=name) for key, name in models),
        successors=dict(successors or {}),
    )


async def _no_window(_key: str) -> int:
    return 0


class UnifiedFallbackOrderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        quota_exclusions.clear()

    def tearDown(self) -> None:
        quota_exclusions.clear()

    async def _run(
        self,
        behaviour: dict[str, Exception | str],
        catalog: CatalogSnapshot,
        *,
        chain: list[str] | None = None,
        agent_slot: str = "",
        model_id: str = "old",
        calls: list[str] | None = None,
    ):
        calls = [] if calls is None else calls

        async def invoke(model: str) -> str:
            calls.append(model)
            outcome = behaviour.get(model, _http(404, "MODEL_NOT_FOUND"))
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        emit = AsyncMock()
        with patch.object(model_failover, "emit_custom_event", emit):
            result = await invoke_with_failover(
                invoke,
                model_id=model_id,
                source="agent",
                window_of=_no_window,
                catalog_loader=AsyncMock(return_value=catalog),
                chain_loader=lambda: list(chain or []),
                agent_slot_loader=lambda: agent_slot,
            )
        return result, calls, emit

    async def test_successor_is_tried_first_and_counts_as_a_switch(self) -> None:
        catalog = _catalog(("new", "New"), ("slot", "Slot"), ("c", "C"), successors={"old": "new"})
        (resp, model, _failed), calls, emit = await self._run({"new": "ok"}, catalog, chain=["c"], agent_slot="slot")
        self.assertEqual((resp, model, calls), ("ok", "new", ["old", "new"]))
        payload = emit.await_args_list[0].args[1]
        self.assertEqual((payload["to_model"], payload["reason"]), ("new", FAILOVER_REASON_MODEL_UNAVAILABLE))
        self.assertEqual(payload["attempt"], 1)

    async def test_same_display_name_comes_before_agent_slot_and_chain(self) -> None:
        catalog = _catalog(
            ("old", " Shared Name "), ("other", "Other"), ("twin", "shared name"), ("twin2", "Shared Name")
        )
        (_resp, model, _failed), calls, _emit = await self._run(
            {"twin": "ok"}, catalog, chain=["other"], agent_slot="other"
        )
        self.assertEqual(model, "twin")
        self.assertEqual(calls, ["old", "twin"])

    async def test_order_successor_name_slot_chain(self) -> None:
        catalog = _catalog(
            ("old", "Name"), ("succ", "S"), ("twin", "name"), ("slot", "Slot"), ("c1", "C1"), successors={"old": "succ"}
        )
        calls: list[str] = []
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run({}, catalog, chain=["c1"], agent_slot="slot", calls=calls)
        # 后继也算一次切换：上限内依次是后继、同名、兜底槽，然后才轮到兜底链。
        expected = ["succ", "twin", "slot", "c1"][:MAX_MODEL_FAILOVERS]
        self.assertEqual(calls, ["old", *expected])
        self.assertEqual(failover_attempts(ctx.exception), expected)
        # 次数用尽且最后一次仍是模型不可用：同样以「无候选」稳定码结束。
        self.assertEqual(ctx.exception.info.code, CODE_MODEL_UNAVAILABLE_NO_FALLBACK)

    async def test_model_unavailable_without_candidates_ends_with_stable_code(self) -> None:
        catalog = _catalog(("x", "X"), ("y", "Y"))
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run({}, catalog)
        error = ctx.exception
        self.assertEqual(error.info.code, CODE_MODEL_UNAVAILABLE_NO_FALLBACK)
        self.assertFalse(error.info.retryable)
        # 原信封的关联字段保留，原异常挂在 __cause__ 上。
        self.assertEqual(error.info.request_id, "req-1")
        self.assertIsInstance(error.__cause__, BackendProxyHttpError)
        self.assertEqual(error.__cause__.info.code, "MODEL_NOT_FOUND")

    async def test_candidates_all_failed_still_ends_with_stable_code_and_attempts(self) -> None:
        catalog = _catalog(("succ", "S"), successors={"old": "succ"})
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run({}, catalog)
        self.assertEqual(ctx.exception.info.code, CODE_MODEL_UNAVAILABLE_NO_FALLBACK)
        self.assertEqual(failover_attempts(ctx.exception), ["succ"])

    async def test_text_only_model_unavailable_builds_structured_error(self) -> None:
        catalog = _catalog(("x", "X"))
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run({"old": RuntimeError("Backend LLM error: MODEL_NOT_FOUND")}, catalog)
        self.assertEqual(ctx.exception.info.code, CODE_MODEL_UNAVAILABLE_NO_FALLBACK)
        self.assertFalse(ctx.exception.info.retryable)

    async def test_other_reasons_keep_random_pool(self) -> None:
        catalog = _catalog(("old", "Old"), ("only", "Only"))
        (_resp, model, _failed), _calls, _emit = await self._run(
            {"old": _http(429, "PROVIDER_RATE_LIMITED"), "only": "ok"}, catalog
        )
        self.assertEqual(model, "only")

    async def test_quota_exhausted_switches_and_excludes_key_from_random_pool(self) -> None:
        catalog = _catalog(("old", "Old"), ("backup", "Backup"))
        (_resp, model, _failed), _calls, emit = await self._run(
            {"old": _http(402, "PROVIDER_QUOTA_EXHAUSTED"), "backup": "ok"}, catalog
        )
        self.assertEqual(model, "backup")
        self.assertEqual(emit.await_args_list[0].args[1]["reason"], FAILOVER_REASON_QUOTA_EXHAUSTED)
        self.assertIn("old", quota_exclusions.active())
        # 另一次调用从 backup 出发：额度用尽的 old 不进随机池，没有别的候选就原样失败。
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run({"backup": _http(429, "PROVIDER_RATE_LIMITED")}, catalog, model_id="backup")
        self.assertEqual(ctx.exception.info.code, "PROVIDER_RATE_LIMITED")

    async def test_enabled_loader_only_keeps_legacy_behaviour(self) -> None:
        async def invoke(model: str) -> str:
            if model == "a":
                raise _http(404, "MODEL_NOT_FOUND")
            return "ok"

        with patch.object(model_failover, "emit_custom_event", AsyncMock()):
            _resp, model, _failed = await invoke_with_failover(
                invoke,
                model_id="a",
                source="agent",
                window_of=_no_window,
                enabled_loader=AsyncMock(return_value={"a", "b"}),
                chain_loader=lambda: ["b"],
            )
        self.assertEqual(model, "b")

    async def test_models_declaring_no_chat_are_never_picked(self) -> None:
        """P-034：目录声明不能对话的模型，后继指向它、随机池里有它都不挑。"""
        no_chat = CatalogModel(key="no-chat", name="N", chat_capable=False)
        catalog = CatalogSnapshot(
            models=(CatalogModel(key="old", name="O"), no_chat, CatalogModel(key="ok-model", name="K")),
            successors={"old": "no-chat"},
        )
        (_resp, model, _failed), calls, _emit = await self._run(
            {"ok-model": "ok"}, catalog, chain=["no-chat", "ok-model"], agent_slot="no-chat"
        )
        self.assertEqual((model, calls), ("ok-model", ["old", "ok-model"]))
        catalog = CatalogSnapshot(models=(CatalogModel(key="old", name="O"), no_chat))
        with self.assertRaises(BackendProxyHttpError):
            await self._run({"old": _http(429, "PROVIDER_RATE_LIMITED")}, catalog)


class DeclaresNoChatTests(unittest.TestCase):
    def test_only_explicit_declarations_count(self) -> None:
        from app.llm.model_catalog import declares_no_chat

        self.assertTrue(declares_no_chat({"capabilities": {"chat": False}}))
        self.assertTrue(declares_no_chat({"modality": "embedding"}))
        self.assertFalse(declares_no_chat({"capabilities": {"chat": True}, "modality": "llm"}))
        self.assertFalse(declares_no_chat({"capabilities": {"chat": None}}))
        # 输出上限不当暗号（维护者 12-14 定）。
        self.assertFalse(declares_no_chat({"capabilities": {"max_output_tokens": 0}}))
        self.assertFalse(declares_no_chat({}))

    def test_core_catalog_passes_chat_through(self) -> None:
        from app.llm.core.catalog import catalog_payload

        items = [
            {"model_id": "a", "capabilities": {"chat": False}},
            {"model_id": "b", "chat": False},
            {"model_id": "c"},
        ]
        caps = [model["capabilities"].get("chat") for model in catalog_payload({"items": items})["models"]]
        self.assertEqual(caps, [False, False, None])


if __name__ == "__main__":
    unittest.main()
