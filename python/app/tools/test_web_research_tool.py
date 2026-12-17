"""联网调研工具注册、模式面与动态保护单测。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from app.agent.services.mode_policy import (
    CHAT_ALLOWED_TOOLS,
    MODE_AGENT,
    MODE_CHAT,
    READONLY_TOOLS,
    WEB_RESEARCH_TOOL_NAMES,
    filter_tools_by_mode,
    is_tool_allowed,
)
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import StructuredTool
from app.tools.web_research_constants import WEB_RESEARCH_FAILURE_THRESHOLD
from app.tools.web_research_tool import (
    ALL_WEB_RESEARCH_TOOLS,
    _reset_turn_counters_for_tests,
    fetch_page,
    web_search,
)


@pytest.fixture(autouse=True)
def reset_web_research_state() -> None:
    _reset_turn_counters_for_tests()


@pytest.mark.asyncio
async def test_search_has_no_fixed_call_quota_and_caches_duplicates() -> None:
    with (
        patch("app.tools.web_research_tool._tid", return_value="thread-search"),
        patch("app.tools.web_research_tool._proxy") as proxy_factory,
    ):
        proxy_factory.return_value.web_research_search = AsyncMock(
            return_value={
                "provider": "baidu_html",
                "results": [
                    {
                        "title": "Result",
                        "url": "https://example.com",
                        "snippet": "Summary",
                    }
                ],
            }
        )
        for index in range(5):
            result = await web_search.ainvoke({"query": f"query {index}", "max_results": 5})
            assert "provider=baidu_html" in result

        cached = await web_search.ainvoke({"query": "  QUERY   0 ", "max_results": 5})

    assert "(cached)" in cached
    assert proxy_factory.return_value.web_research_search.await_count == 5


@pytest.mark.asyncio
async def test_fetch_has_no_fixed_call_quota() -> None:
    with (
        patch("app.tools.web_research_tool._tid", return_value="thread-fetch"),
        patch("app.tools.web_research_tool._proxy") as proxy_factory,
    ):
        proxy_factory.return_value.web_research_fetch = AsyncMock(
            return_value={
                "final_url": "https://example.com",
                "title": "Example",
                "content_markdown": "Body",
                "truncated": False,
            }
        )
        for index in range(6):
            result = await fetch_page.ainvoke({"url": f"https://example.com/{index}"})
            assert "Title: Example" in result

    assert proxy_factory.return_value.web_research_fetch.await_count == 6


@pytest.mark.asyncio
async def test_repeated_failures_open_temporary_circuit() -> None:
    with (
        patch("app.tools.web_research_tool._tid", return_value="thread-failure"),
        patch("app.tools.web_research_tool._proxy") as proxy_factory,
    ):
        proxy_factory.return_value.web_research_search = AsyncMock(side_effect=RuntimeError("network down"))
        for _ in range(WEB_RESEARCH_FAILURE_THRESHOLD):
            result = await web_search.ainvoke({"query": "unstable", "max_results": 5})
            assert "network down" in result

        blocked = await web_search.ainvoke({"query": "another query", "max_results": 5})

    assert "已暂停请求" in blocked
    assert proxy_factory.return_value.web_research_search.await_count == WEB_RESEARCH_FAILURE_THRESHOLD


def test_web_research_tools_exported() -> None:
    names = {tool.name for tool in ALL_WEB_RESEARCH_TOOLS}
    assert names == {"fetch_page", "web_search"}
    assert fetch_page.name == "fetch_page"
    assert web_search.name == "web_search"


def test_web_search_schema_exposes_provider_only_in_tool_description() -> None:
    function = convert_to_tool_schema(web_search)["function"]
    properties = function["parameters"]["properties"]
    provider_schema = properties["provider"]
    provider_options = next(branch["enum"] for branch in provider_schema["anyOf"] if "enum" in branch)

    assert provider_options == ["baidu", "google"]
    assert "Baidu" in function["description"]
    assert "Google" in function["description"]


def test_readonly_includes_web_research_but_chat_excludes() -> None:
    assert WEB_RESEARCH_TOOL_NAMES <= READONLY_TOOLS
    assert WEB_RESEARCH_TOOL_NAMES.isdisjoint(CHAT_ALLOWED_TOOLS)


def test_filter_tools_chat_drops_web_research() -> None:
    tools = [
        StructuredTool.from_function(coroutine=_noop, name="read", description="r"),
        StructuredTool.from_function(coroutine=_noop, name="fetch_page", description="f"),
        StructuredTool.from_function(coroutine=_noop, name="web_search", description="s"),
        StructuredTool.from_function(coroutine=_noop, name="ask_user", description="a"),
    ]
    chat_names = [tool.name for tool in filter_tools_by_mode(tools, MODE_CHAT)]
    assert chat_names == ["read", "ask_user"]
    agent_names = [tool.name for tool in filter_tools_by_mode(tools, MODE_AGENT)]
    assert "fetch_page" in agent_names
    assert "web_search" in agent_names


async def _noop() -> str:
    return "ok"


def test_agent_allows_web_research() -> None:
    assert is_tool_allowed("fetch_page", MODE_AGENT)
    assert is_tool_allowed("web_search", MODE_AGENT)
    assert not is_tool_allowed("fetch_page", MODE_CHAT)


def test_task_builder_excludes_web_research() -> None:
    tools = [
        StructuredTool.from_function(coroutine=_noop, name="fetch_page", description="f"),
        StructuredTool.from_function(coroutine=_noop, name="web_search", description="s"),
        StructuredTool.from_function(coroutine=_noop, name="ask_user", description="a"),
        StructuredTool.from_function(coroutine=_noop, name="graph_snapshot", description="g"),
    ]
    names = {tool.name for tool in filter_tools_by_mode(tools, MODE_AGENT, task_builder=True)}
    assert "fetch_page" not in names
    assert "web_search" not in names
    assert "ask_user" in names
    assert "graph_snapshot" in names
    assert not is_tool_allowed("fetch_page", MODE_AGENT, task_builder=True)
    assert not is_tool_allowed("web_search", MODE_AGENT, task_builder=True)


def test_fetch_page_same_thread_url_cache(monkeypatch) -> None:
    import asyncio

    from app.tools import web_research_tool as wrt

    wrt._reset_turn_counters_for_tests()
    calls: list[str] = []

    class _Proxy:
        async def web_research_fetch(self, *, url: str, timeout_secs=None):
            calls.append(url)
            return {
                "url": url,
                "final_url": url,
                "title": "T",
                "content_markdown": "body",
                "truncated": False,
                "content_type": "text/html",
            }

    monkeypatch.setattr(wrt, "_proxy", lambda: _Proxy())
    monkeypatch.setattr(wrt, "_tid", lambda: "thread-cache-1")

    first = asyncio.run(wrt.fetch_page.ainvoke({"url": "https://example.com/a"}))
    second = asyncio.run(wrt.fetch_page.ainvoke({"url": "https://example.com/a"}))
    assert len(calls) == 1
    assert "(cached)" not in first
    assert "(cached)" in second
    assert "body" in second
