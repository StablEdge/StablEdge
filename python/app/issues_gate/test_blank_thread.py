"""Q315 后续：没有会话作用域时，发给宿主 / 前端的请求不带 thread 字段，绝不发空串。

宿主侧把 trim 后为空的 thread 当「没带」，本机有 open 外部任务时判 unclear（NoExec）；
sidecar 这边不再制造空串，口径两侧一致。
"""

from __future__ import annotations

from typing import Any

import pytest

from app.issues_gate import gate_thread
from app.issues_gate.gate_thread import GATE_THREAD_ID_FIELD, gate_thread_id, with_gate_thread
from app.security_proxy import browser
from app.tools import secret_env_tool

BLANKS = [None, "", "   "]
THREAD = "thread-agent"


@pytest.mark.parametrize("scope", BLANKS)
def test_with_gate_thread_omits_field_without_scope(monkeypatch: pytest.MonkeyPatch, scope: str | None) -> None:
    monkeypatch.setattr(gate_thread, "fs_scope_thread_id", lambda: scope)
    assert gate_thread_id() == ""
    payload = with_gate_thread({"name": "x", GATE_THREAD_ID_FIELD: "stale"})
    assert GATE_THREAD_ID_FIELD not in payload
    assert payload == {"name": "x"}


def test_with_gate_thread_keeps_value_with_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gate_thread, "fs_scope_thread_id", lambda: THREAD)
    assert with_gate_thread({})[GATE_THREAD_ID_FIELD] == THREAD


@pytest.mark.parametrize("scope", BLANKS)
def test_web_read_payload_omits_thread_without_scope(monkeypatch: pytest.MonkeyPatch, scope: str | None) -> None:
    monkeypatch.setattr(gate_thread, "fs_scope_thread_id", lambda: scope)
    payload = browser._with_web_threads({"url": "https://example.com"})
    assert "thread_id" not in payload
    assert GATE_THREAD_ID_FIELD not in payload


def test_web_read_payload_carries_thread_with_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gate_thread, "fs_scope_thread_id", lambda: THREAD)
    payload = browser._with_web_threads({})
    assert payload["thread_id"] == THREAD
    assert payload[GATE_THREAD_ID_FIELD] == THREAD


async def _card_question(monkeypatch: pytest.MonkeyPatch, scope: str | None) -> dict[str, Any]:
    seen: list[list[dict[str, Any]]] = []

    async def _capture(_batch_id: str, questions: list[dict[str, Any]]) -> None:
        seen.append(questions)
        return None

    monkeypatch.setattr(secret_env_tool, "fs_scope_thread_id", lambda: scope)
    monkeypatch.setattr(secret_env_tool, "dispatch_and_wait", _capture)
    assert await secret_env_tool._ask("secret_env", "提示", {"names": ["A"]}) is None
    return seen[0][0]


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", BLANKS)
async def test_secret_env_card_omits_thread_without_scope(monkeypatch: pytest.MonkeyPatch, scope: str | None) -> None:
    question = await _card_question(monkeypatch, scope)
    assert "thread_id" not in question
    assert question["names"] == ["A"]


@pytest.mark.asyncio
async def test_secret_env_card_carries_thread_with_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    question = await _card_question(monkeypatch, THREAD)
    assert question["thread_id"] == THREAD
