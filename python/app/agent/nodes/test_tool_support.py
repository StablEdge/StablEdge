"""P-038：模型声明不支持工具时按纯对话发，不带 tools；没声明或取不到档案照旧绑定。"""

from __future__ import annotations

import logging
from typing import Any
from unittest import mock

import pytest

from app.agent.nodes import agent_node_request, tool_support
from app.agent.nodes.tool_support import model_accepts_tools, profile_accepts_tools
from app.llm import model_catalog
from app.primitives.messages import HumanMessage
from app.primitives.tools import StructuredTool


class _Engine:
    def __init__(self, profile: Any = None, error: Exception | None = None) -> None:
        self._profile, self._error = profile, error

    async def get_model_profile(self, model_key: str) -> Any:
        if self._error is not None:
            raise self._error
        return self._profile


@pytest.mark.parametrize(
    ("profile", "expected"),
    [
        ({"supports_tools": False}, False),
        ({"supports_tools": True, "capabilities": {"tools": False}}, False),
        ({"supports_tools": True, "capabilities": {"tools": True}}, True),
        ({"capabilities": {"tools": None}}, True),
        ({}, True),
        (None, True),
    ],
)
def test_profile_accepts_tools(profile: Any, expected: bool) -> None:
    assert profile_accepts_tools(profile) is expected


@pytest.mark.asyncio
async def test_declared_no_tools_warns_once(caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tool_support, "_warned", set())
    engine = _Engine({"supports_tools": False})
    with caplog.at_level(logging.WARNING, logger=tool_support.__name__):
        assert await model_accepts_tools(engine, "tiny") is False
        assert await model_accepts_tools(engine, "tiny") is False
    assert len([r for r in caplog.records if "tiny" in r.getMessage()]) == 1


@pytest.mark.asyncio
async def test_profile_lookup_failure_keeps_tools() -> None:
    assert await model_accepts_tools(_Engine(error=RuntimeError("down")), "m") is True
    assert await model_accepts_tools(object(), "m") is True


class _LLM:
    def __init__(self) -> None:
        self.bound: list[list[str]] = []

    def bind_tools(self, tools: list[Any]) -> _LLM:
        self.bound.append([tool.name for tool in tools])
        return self

    def bind(self, **_kwargs: Any) -> _LLM:
        return self


class _RequestEngine(_Engine):
    def __init__(self, profile: Any) -> None:
        super().__init__(profile)
        self.llm = _LLM()

    async def get_model(self, _model_id: str) -> _LLM:
        return self.llm


class _Prompt:
    def __init__(self) -> None:
        self.tool_names: list[str] = []

    async def build(self, _state: Any, tools: list[Any], **_kwargs: Any) -> str:
        self.tool_names = [tool.name for tool in tools]
        return "system"


def _tool() -> StructuredTool:
    async def _run(path: str) -> str:
        return path

    return StructuredTool.from_function(coroutine=_run, name="pdf_read", description="pdf_read")


async def _prepare(monkeypatch: pytest.MonkeyPatch, profile: Any) -> tuple[_RequestEngine, _Prompt]:
    async def ungated(tools: list[Any], **_kwargs: Any) -> list[Any]:
        return list(tools)

    async def no_catalog(_state: Any, _config: Any) -> None:
        return None

    monkeypatch.setattr(agent_node_request, "filter_gated_tools", ungated)
    monkeypatch.setattr(tool_support, "_warned", set())
    engine, prompt = _RequestEngine(profile), _Prompt()
    state = {"messages": [HumanMessage(content="hi")], "model_config": {"agent": "m"}, "chat_mode": "agent"}
    await agent_node_request._prepare_agent_request(
        engine, [_tool()], prompt, state, state["messages"], "m", None, no_catalog
    )
    return engine, prompt


@pytest.mark.asyncio
async def test_request_without_tool_support_binds_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    engine, prompt = await _prepare(monkeypatch, {"supports_tools": False})
    assert engine.llm.bound == []
    assert prompt.tool_names == []


@pytest.mark.asyncio
async def test_request_with_tool_support_binds_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    engine, prompt = await _prepare(monkeypatch, {"context_window": 4096})
    assert engine.llm.bound == [["pdf_read"]]
    assert prompt.tool_names == ["pdf_read"]


def test_me_local_profile_carries_no_tools_flag() -> None:
    catalog = {"models": [{"model_key": "tiny", "capabilities": {"tools": False, "context_window_tokens": 4096}}]}
    with (
        mock.patch.object(model_catalog.core_client, "is_installed", return_value=True),
        mock.patch.object(model_catalog, "local_catalog", return_value=catalog),
    ):
        profile = model_catalog.local_model_profile("tiny")
    assert profile == {"context_window": 4096, "supports_tools": False}
    assert profile_accepts_tools(profile) is False
