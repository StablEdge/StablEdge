"""在已登记、可用的本地 CLI 里按关键词检索（``tool_search`` 追加 CLI 条目用；纯 Python，不发请求）。

- ``select:cli:<名>[,cli:<名>…]``：按名字精确取，顺序同输入，没有的名字跳过；
- 其余按关键词打分：命中名字记 :data:`CLI_SEARCH_NAME_WEIGHT`、用途记 :data:`CLI_SEARCH_SUMMARY_WEIGHT`、
  调用写法记 :data:`CLI_SEARCH_INVOCATION_WEIGHT`，各关键词累加；同分按名字排序，取前 *top_k* 条。
- 中文：关键词整体是子串即命中；整体不命中时，关键词里连续汉字的任一相邻两字（词）命中也算，
  单个汉字作关键词时按字匹配。所以「飞书消息」「飞书 消息」「多维表格」都能找到飞书 CLI。
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from app.cli.constants import (
    CLI_NAME_PREFIX,
    CLI_SEARCH_INVOCATION_WEIGHT,
    CLI_SEARCH_NAME_WEIGHT,
    CLI_SEARCH_SUMMARY_WEIGHT,
    CLI_SELECT_PREFIX,
)
from app.cli.gateway import CliIndexTool

#: 关键词分隔符：空白与中英文逗号、顿号（与内置工具检索同一套）。
_TERM_SPLIT = re.compile(r"[\s,，、]+")
#: 连续汉字（CJK 统一表意文字基本区与扩展 A 区）。
_CJK_RUN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]+")
#: 汉字按相邻几个字切成「词」。
_CJK_GRAM = 2


def _select_names(query: str) -> list[str] | None:
    """``select:`` 查询里带 ``cli:`` 前缀的名字；不是 ``select:`` 查询时为 None。"""
    text = query.strip()
    if not text.lower().startswith(CLI_SELECT_PREFIX):
        return None
    terms = (term for term in _TERM_SPLIT.split(text[len(CLI_SELECT_PREFIX) :]) if term)
    names = (term[len(CLI_NAME_PREFIX) :] for term in terms if term.lower().startswith(CLI_NAME_PREFIX))
    return [name for name in dict.fromkeys(names) if name]


def _grams(term: str) -> list[str]:
    grams: list[str] = []
    for run in _CJK_RUN.findall(term):
        grams.extend(run[i : i + _CJK_GRAM] for i in range(max(len(run) - _CJK_GRAM + 1, 0)))
    return grams


def _hits(term: str, grams: list[str], field: str) -> bool:
    return term in field or any(gram in field for gram in grams)


def _score(tool: CliIndexTool, terms: list[str]) -> int:
    name, summary, invocation = tool.name.lower(), tool.summary.lower(), tool.invocation.lower()
    total = 0
    for term in terms:
        grams = _grams(term)
        total += CLI_SEARCH_NAME_WEIGHT if _hits(term, grams, name) else 0
        total += CLI_SEARCH_SUMMARY_WEIGHT if _hits(term, grams, summary) else 0
        total += CLI_SEARCH_INVOCATION_WEIGHT if _hits(term, grams, invocation) else 0
    return total


def search_cli(tools: Iterable[CliIndexTool], query: str, top_k: int) -> list[CliIndexTool]:
    """按 *query* 检索 *tools*；没有命中、查询为空或 *top_k* ≤ 0 时为空列表。同名只取第一条。"""
    unique: dict[str, CliIndexTool] = {}
    for tool in tools:
        unique.setdefault(tool.name, tool)
    if top_k <= 0:
        return []
    names = _select_names(query)
    if names is not None:
        return [unique[name] for name in names if name in unique][:top_k]
    terms = [term.lower() for term in _TERM_SPLIT.split(query.strip()) if term]
    if not terms:
        return []
    scored = [(-score, tool.name, tool) for tool in unique.values() if (score := _score(tool, terms))]
    return [tool for _, _, tool in sorted(scored, key=lambda item: item[:2])[:top_k]]
