"""Q279-S6：独立摘要请求被 DAB 拒收 Skill 结果时换占位重发一次；其余情况原样抛出。全部合成样本。"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest

from app.agent.context.compact_summary import SummaryCall, SummaryInput, request_summary
from app.agent.skill_result_constants import (
    SKILL_RESULT_RETRY_LIMIT,
    SKILL_RESULT_WITHHELD_PLACEHOLDER,
    SKILL_TOOL_NAME,
)
from app.llm.proxy.errors import BackendProxyHttpError, error_from_event, error_from_response
from app.llm.proxy.upstream_error import CATEGORY_DAB_ENCRYPTION_SKILL
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage

SKILL_CALL_ID = "call_skill_1"
OTHER_CALL_ID = "call_read_1"
SKILL_BODY = "synthetic skill result FAKE-MARKER-1"
OTHER_BODY = "synthetic file listing"
SUMMARY = "<handoff_state>\n1. User Goal: synthetic\n</handoff_state>"
CONTEXT_WINDOW = 200_000


def _envelope(details: dict[str, Any]) -> dict[str, Any]:
    return {
        "error": "synthetic skill result rejected",
        "status": 400,
        "category": CATEGORY_DAB_ENCRYPTION_SKILL,
        "code": "SYNTHETIC_SKILL_RESULT_INVALID",
        "details": details,
        "retryable": False,
    }


def _stream_error(details: dict[str, Any]) -> BaseException:
    return error_from_event({"type": "error", **_envelope(details)})


def _http_error(details: dict[str, Any]) -> BaseException:
    body = json.dumps({"detail": _envelope(details)}).encode()
    return error_from_response(httpx.Response(400, content=body))


class _LLM:
    def __init__(self, sent: list[dict[str, Any]], failures: list[BaseException]) -> None:
        self._sent = sent
        self._failures = failures

    def bind(self, **_kwargs: Any) -> _LLM:
        return self

    async def ainvoke(self, messages: list[BaseMessage], config: Any = None) -> AIMessage:  # noqa: ARG002
        assert isinstance(messages[0], SystemMessage)
        self._sent.append({m.tool_call_id: m.content for m in messages if isinstance(m, ToolMessage)})
        if self._failures:
            raise self._failures.pop(0)
        return AIMessage(content=SUMMARY)


class _Engine:
    def __init__(self, failures: list[BaseException]) -> None:
        self.sent: list[dict[str, Any]] = []
        self._llm = _LLM(self.sent, failures)

    async def get_model(self, _model_id: str) -> _LLM:
        return self._llm


def _prep() -> list[BaseMessage]:
    calls = [
        {"id": SKILL_CALL_ID, "name": SKILL_TOOL_NAME, "args": {"skill_name": "synthetic"}},
        {"id": OTHER_CALL_ID, "name": "file_list", "args": {"path": "."}},
    ]
    return [
        HumanMessage(content="hi", id="m-human"),
        AIMessage(content="", tool_calls=calls, id="m-ai"),
        ToolMessage(content=SKILL_BODY, tool_call_id=SKILL_CALL_ID, id="m-skill"),
        ToolMessage(content=OTHER_BODY, tool_call_id=OTHER_CALL_ID, id="m-other"),
    ]


def _summarize(engine: _Engine) -> str:
    prep = _prep()
    inp = SummaryInput(micro_messages=list(prep), prep=prep, char_budget=CONTEXT_WINDOW, dehydrated=0)
    call = SummaryCall(model_id="test-model", context_window=CONTEXT_WINDOW, tokens_before=1, thread_id="t-s6")
    return asyncio.run(request_summary(inp, engine, call)).raw_text  # type: ignore[arg-type]


@pytest.mark.parametrize("rejection", [_stream_error, _http_error])
def test_rejection_withholds_and_resends_once(rejection: Any) -> None:
    engine = _Engine([rejection({"tool_use_ids": [SKILL_CALL_ID]})])
    assert _summarize(engine) == SUMMARY
    first, second = engine.sent
    assert first[SKILL_CALL_ID] == SKILL_BODY
    assert second[SKILL_CALL_ID] == SKILL_RESULT_WITHHELD_PLACEHOLDER
    assert second[OTHER_CALL_ID] == OTHER_BODY


def test_second_rejection_is_raised() -> None:
    failures = [_stream_error({"tool_use_ids": [SKILL_CALL_ID]}) for _ in range(SKILL_RESULT_RETRY_LIMIT + 1)]
    engine = _Engine(failures)
    with pytest.raises(BackendProxyHttpError):
        _summarize(engine)
    assert len(engine.sent) == SKILL_RESULT_RETRY_LIMIT + 1


def test_missing_ids_raise_without_resend() -> None:
    engine = _Engine([_stream_error({})])
    with pytest.raises(BackendProxyHttpError):
        _summarize(engine)
    assert len(engine.sent) == 1


@pytest.mark.parametrize("call_id", [OTHER_CALL_ID, "call_not_in_history"])
def test_ids_without_verbatim_result_raise_without_resend(call_id: str) -> None:
    engine = _Engine([_stream_error({"tool_use_id": call_id})])
    with pytest.raises(BackendProxyHttpError):
        _summarize(engine)
    assert len(engine.sent) == 1


def test_non_skill_error_is_raised_unchanged() -> None:
    failure = ValueError("synthetic non-skill failure")
    engine = _Engine([failure])
    with pytest.raises(ValueError) as caught:
        _summarize(engine)
    assert caught.value is failure
    assert len(engine.sent) == 1
