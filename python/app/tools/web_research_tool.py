"""Agent 联网调研工具：`fetch_page` / `web_search`（经 Security Gateway，无商用 Search API）。"""

from __future__ import annotations

import asyncio
import time
from collections import defaultdict
from typing import Literal

from app.config import config
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.web_research_constants import (
    DEFAULT_SEARCH_RESULTS,
    FETCH_CACHE_MAX_PER_THREAD,
    FETCH_CACHE_TTL_SECS,
    FETCH_PAGE_TOOL_NAME,
    MAX_SEARCH_RESULTS,
    SEARCH_CACHE_MAX_PER_THREAD,
    SEARCH_CACHE_TTL_SECS,
    WEB_RESEARCH_FAILURE_COOLDOWN_SECS,
    WEB_RESEARCH_FAILURE_THRESHOLD,
    WEB_RESEARCH_MAX_CONCURRENCY,
    WEB_SEARCH_TOOL_NAME,
)

# thread_id -> url -> (expires_at, formatted_result)
_fetch_cache: dict[str, dict[str, tuple[float, str]]] = defaultdict(dict)
# thread_id -> normalized query/limit -> (expires_at, formatted_result)
_search_cache: dict[str, dict[str, tuple[float, str]]] = defaultdict(dict)
# thread_id -> (consecutive failures, circuit open until)
_failure_state: dict[str, tuple[int, float]] = {}
_network_slots = asyncio.Semaphore(WEB_RESEARCH_MAX_CONCURRENCY)


def _tid() -> str:
    return current_thread_id.get() or "default"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _reset_turn_counters_for_tests() -> None:
    _fetch_cache.clear()
    _search_cache.clear()
    _failure_state.clear()


def _cache_get(tid: str, url: str) -> str | None:
    bucket = _fetch_cache.get(tid)
    if not bucket:
        return None
    entry = bucket.get(url)
    if not entry:
        return None
    expires_at, payload = entry
    if expires_at < time.monotonic():
        bucket.pop(url, None)
        return None
    return payload


def _cache_put(tid: str, url: str, payload: str) -> None:
    bucket = _fetch_cache[tid]
    if len(bucket) >= FETCH_CACHE_MAX_PER_THREAD and url not in bucket:
        # 淘汰最早过期项
        oldest = min(bucket.items(), key=lambda item: item[1][0])
        bucket.pop(oldest[0], None)
    bucket[url] = (time.monotonic() + FETCH_CACHE_TTL_SECS, payload)


def _search_cache_key(query: str, limit: int, provider: str | None) -> str:
    return f"{' '.join(query.casefold().split())}\0{limit}\0{provider or 'settings_default'}"


def _search_cache_get(tid: str, key: str) -> str | None:
    bucket = _search_cache.get(tid)
    if not bucket or key not in bucket:
        return None
    expires_at, payload = bucket[key]
    if expires_at < time.monotonic():
        bucket.pop(key, None)
        return None
    return payload


def _search_cache_put(tid: str, key: str, payload: str) -> None:
    bucket = _search_cache[tid]
    if len(bucket) >= SEARCH_CACHE_MAX_PER_THREAD and key not in bucket:
        oldest = min(bucket.items(), key=lambda item: item[1][0])
        bucket.pop(oldest[0], None)
    bucket[key] = (time.monotonic() + SEARCH_CACHE_TTL_SECS, payload)


def _circuit_error(tid: str) -> str | None:
    failures, open_until = _failure_state.get(tid, (0, 0.0))
    remaining = open_until - time.monotonic()
    if failures >= WEB_RESEARCH_FAILURE_THRESHOLD and remaining > 0:
        return f"联网调研连续失败，已暂停请求约 {max(1, round(remaining))} 秒后自动恢复。"
    if open_until:
        _failure_state.pop(tid, None)
    return None


def _record_success(tid: str) -> None:
    _failure_state.pop(tid, None)


def _record_failure(tid: str) -> None:
    failures, _ = _failure_state.get(tid, (0, 0.0))
    failures += 1
    open_until = (
        time.monotonic() + WEB_RESEARCH_FAILURE_COOLDOWN_SECS if failures >= WEB_RESEARCH_FAILURE_THRESHOLD else 0.0
    )
    _failure_state[tid] = (failures, open_until)


def _format_fetch_result(url: str, result: dict) -> str:
    title = result.get("title") or ""
    body = result.get("content_markdown") or ""
    truncated = bool(result.get("truncated"))
    final_url = result.get("final_url") or url
    header = f"URL: {final_url}"
    if title:
        header += f"\nTitle: {title}"
    if truncated:
        header += "\n(truncated)"
    return f"{header}\n\n{body}"


def _mark_cached(formatted: str) -> str:
    lines = formatted.split("\n")
    if lines and lines[0].startswith("URL:"):
        return "\n".join([lines[0], "(cached)", *lines[1:]])
    return f"(cached)\n{formatted}"


@tool(FETCH_PAGE_TOOL_NAME)
async def fetch_page(url: str) -> str:
    """Read the body of a public web page over HTTPS (as Markdown) without opening a browser.

    For known URLs where you only need to read docs/articles. Does not run page JS or handle login walls.
    Use browser when you need to click, log in or check visually; fall back to browser when fetch fails, is empty or is blocked by anti-bot measures, and tell the user.
    Reads only public web pages, not local files (use text_file for local files).

    Args:
        url: https URLs only (http / private network addresses are rejected)

    Returns:
        Title and Markdown body; may include a truncated notice. Unrelated to the local ripgrep `/secure/search`.
    """
    tid = _tid()
    cache_key = (url or "").strip()
    cached = _cache_get(tid, cache_key) if cache_key else None
    if cached is not None:
        return _mark_cached(cached)
    if circuit_error := _circuit_error(tid):
        return f"fetch_page 失败: {circuit_error}"
    try:
        async with _network_slots:
            result = await _proxy().web_research_fetch(url=url)
        _record_success(tid)
        formatted = _format_fetch_result(url, result)
        if cache_key:
            _cache_put(tid, cache_key, formatted)
        return formatted
    except Exception as exc:  # noqa: BLE001 — surface gateway errors to the model
        _record_failure(tid)
        return f"fetch_page 失败: {exc}"


@tool(WEB_SEARCH_TOOL_NAME)
async def web_search(
    query: str,
    max_results: int = DEFAULT_SEARCH_RESULTS,
    provider: Literal["baidu", "google"] | None = None,
) -> str:
    """Search the public internet and return candidate pages' titles, URLs, snippets and the actual Provider.

    The tool parses public search result pages; it needs no Search API Key and opens no visible browser.
    Search results are only for finding candidate sources; to verify content, call fetch_page on the result URLs.
    Identical Provider, query and result count are deduplicated for a short time. There is no fixed call quota, but repeated failures trip a short circuit breaker,
    so summarize the results you already have first. It searches only the public internet: use text_file(action="search") for local files
    and skill(action="search") for installed skills; do not mix them up.

    Args:
        query: keywords to search the public internet for.
        max_results: number of results, default 5, min 1, max 10.
        provider: optional search entry. baidu uses Baidu web search; google uses Google web search.
            When omitted, the default entry from the desktop settings is used. Google may return a verification or JavaScript redirect page;
            the tool then fails explicitly and never fabricates search results.

    Returns:
        Text with the actual provider, the original query and a list of titles/URLs/snippets; a clear error on failure.
    """
    tid = _tid()
    limit = max(1, min(int(max_results or DEFAULT_SEARCH_RESULTS), MAX_SEARCH_RESULTS))
    cache_key = _search_cache_key(query, limit, provider)
    if cached := _search_cache_get(tid, cache_key):
        return _mark_cached(cached)
    if circuit_error := _circuit_error(tid):
        return f"web_search 失败: {circuit_error}"
    try:
        async with _network_slots:
            result = await _proxy().web_research_search(
                query=query,
                max_results=limit,
                provider=provider,
            )
        _record_success(tid)
        provider = result.get("provider") or "unknown"
        rows = result.get("results") or []
        lines = [f"provider={provider} query={query!r} count={len(rows)}"]
        for index, item in enumerate(rows, start=1):
            title = item.get("title") or ""
            item_url = item.get("url") or ""
            snippet = item.get("snippet") or ""
            lines.append(f"{index}. {title}\n   {item_url}\n   {snippet}")
        formatted = "\n".join(lines)
        _search_cache_put(tid, cache_key, formatted)
        return formatted
    except Exception as exc:  # noqa: BLE001
        _record_failure(tid)
        return f"web_search 失败: {exc}"


ALL_WEB_RESEARCH_TOOLS = [fetch_page, web_search]
