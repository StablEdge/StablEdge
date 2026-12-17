"""联网调研工具常量（零魔法值）。"""

from __future__ import annotations

ROUTE_WEB_RESEARCH_FETCH = "/secure/web_research/fetch"
ROUTE_WEB_RESEARCH_SEARCH = "/secure/web_research/search"

FETCH_PAGE_TOOL_NAME = "fetch_page"
WEB_SEARCH_TOOL_NAME = "web_search"

# 与 Host web_research::constants 对齐
DEFAULT_SEARCH_RESULTS = 5
MAX_SEARCH_RESULTS = 10

# 取消固定调用次数后保留的动态保护
WEB_RESEARCH_MAX_CONCURRENCY = 4
WEB_RESEARCH_FAILURE_THRESHOLD = 3
WEB_RESEARCH_FAILURE_COOLDOWN_SECS = 30

# 同 thread 短缓存
FETCH_CACHE_TTL_SECS = 600
FETCH_CACHE_MAX_PER_THREAD = 32
SEARCH_CACHE_TTL_SECS = 120
SEARCH_CACHE_MAX_PER_THREAD = 32

WEB_RESEARCH_TOOL_NAMES: frozenset[str] = frozenset({FETCH_PAGE_TOOL_NAME, WEB_SEARCH_TOOL_NAME})
