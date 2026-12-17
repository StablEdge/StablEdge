"""Plan 卡内修改（P2）：只认显式 intent=revise；旧方案进规划输入，plan_done 带 supersedes。"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from unittest.mock import patch

import pytest

from app.api.agent import plan_stream
from app.api.agent.contracts import MessageRequest
from app.api.agent.message_builder import _resolve_confirmed_plan
from app.api.agent.plan_revise import (
    PLAN_CONTEXT_INTENT_KEY,
    PLAN_INTENT_REVISE,
    PLAN_REVISE_OF_KEY,
    PLAN_SUPERSEDES_KEY,
    revise_of,
)
from app.api.agent.sse import SSE
from app.primitives.messages import HumanMessage

_OLD_PLAN: dict[str, Any] = {
    "plan_id": "plan-old",
    "title": "整理报表",
    "summary": "汇总并校验",
    "todos": [
        {"id": "todo-1", "content": "收集数据", "status": "pending"},
        {"id": "todo-2", "content": "生成报表", "status": "pending"},
    ],
    "open_questions": ["用哪个月份？"],
    "answered_questions": {"用哪个月份？": "十月"},
    "original_request": "帮我整理十月报表",
}
_REVISE_CONTEXT = {**_OLD_PLAN, PLAN_CONTEXT_INTENT_KEY: PLAN_INTENT_REVISE, PLAN_REVISE_OF_KEY: "plan-old"}
_NEW_PLAN = {"plan_id": "plan-new", "todos": [{"id": "todo-1", "content": "收集数据"}], "answered_questions": {}}


def _log() -> logging.Logger:
    log = logging.getLogger("test.plan_revise")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    return log


async def _run(plan_context: dict[str, Any] | None, seen: list[dict[str, Any]]) -> list[dict[str, Any]]:
    async def fake(_engine: object, **kwargs: Any) -> dict[str, Any]:
        seen.append(kwargs)
        return dict(_NEW_PLAN)

    with patch.object(plan_stream, "generate_plan", new=fake):
        frames = [
            frame
            async for frame in plan_stream.plan_event_stream(
                engine=object(),
                messages=[HumanMessage(content="第二步改成导出 Excel")],
                model_config={},
                original_request="第二步改成导出 Excel",
                cancel_event=asyncio.Event(),
                log=_log(),
                plan_context=plan_context,
            )
        ]
    return [json.loads(frame[len("data: ") :].strip()) for frame in frames]


def test_revise_of_requires_explicit_intent() -> None:
    assert revise_of(_REVISE_CONTEXT) == "plan-old"
    # 执行方案 / 续写带的 plan_context 没有 intent，不能被当成修改。
    assert revise_of(_OLD_PLAN) is None
    assert revise_of({**_OLD_PLAN, PLAN_CONTEXT_INTENT_KEY: "execute", PLAN_REVISE_OF_KEY: "plan-old"}) is None
    assert revise_of({PLAN_CONTEXT_INTENT_KEY: PLAN_INTENT_REVISE}) is None
    assert revise_of(None) is None


def test_revise_intent_matches_frontend_constant() -> None:
    from pathlib import Path

    frontend = Path(__file__).resolve().parents[4] / "src" / "entities" / "chat" / "planConstants.ts"
    assert f'REVISE: "{PLAN_INTENT_REVISE}"' in frontend.read_text(encoding="utf-8")


def test_execution_plan_context_is_still_a_confirmed_plan() -> None:
    req = MessageRequest(thread_id="t", content="go", model_key="m", chat_mode="agent", plan_context=_OLD_PLAN)
    confirmed = _resolve_confirmed_plan(req)
    assert confirmed is not None
    assert confirmed["plan_id"] == "plan-old"


def test_revise_plan_context_is_not_executed() -> None:
    req = MessageRequest(thread_id="t", content="改", model_key="m", chat_mode="plan", plan_context=_REVISE_CONTEXT)
    assert _resolve_confirmed_plan(req) is None


@pytest.mark.asyncio
async def test_revision_feeds_old_plan_and_marks_supersedes() -> None:
    seen: list[dict[str, Any]] = []
    payloads = await _run(_REVISE_CONTEXT, seen)

    sent = seen[0]["messages"][-1].content
    assert "收集数据" in sent and "十月" in sent
    assert sent.rstrip().endswith("第二步改成导出 Excel")
    done = next(p for p in payloads if p["type"] == SSE.PLAN_DONE)
    assert done[PLAN_SUPERSEDES_KEY] == "plan-old"
    assert done["plan"][PLAN_SUPERSEDES_KEY] == "plan-old"
    assert done["plan"]["answered_questions"] == {"用哪个月份？": "十月"}
    assert done["plan"]["original_request"] == "帮我整理十月报表"


@pytest.mark.asyncio
async def test_plain_plan_request_is_unchanged() -> None:
    seen: list[dict[str, Any]] = []
    payloads = await _run(None, seen)

    assert seen[0]["messages"][-1].content == "第二步改成导出 Excel"
    done = next(p for p in payloads if p["type"] == SSE.PLAN_DONE)
    assert PLAN_SUPERSEDES_KEY not in done
    assert PLAN_SUPERSEDES_KEY not in done["plan"]


@pytest.mark.asyncio
async def test_plan_context_without_revise_intent_does_not_revise() -> None:
    seen: list[dict[str, Any]] = []
    payloads = await _run(_OLD_PLAN, seen)

    assert seen[0]["messages"][-1].content == "第二步改成导出 Excel"
    assert PLAN_SUPERSEDES_KEY not in next(p for p in payloads if p["type"] == SSE.PLAN_DONE)
