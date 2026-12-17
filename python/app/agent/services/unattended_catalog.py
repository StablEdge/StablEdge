"""无人值守工具白名单的可选项清单（任务中心 agent 节点的白名单选择器用）。

白名单一直是"手写工具名"：写错一个字不会报错、不会有日志，只是那个条目永不匹配，
到点跑的时候工具被静默拒掉。要让它变成可选清单，前端就得知道有哪些名字可写——而
这份名字只存在于 sidecar 的工具注册表里，前端和 Rust 都没有副本。

所以清单在这里从**运行时真源**派生，而不是在前端另抄一份：抄的那份迟早和 Python
分叉，那就是把同一个 bug 换了个地方复现。

两级粒度都列：

- 领域工具名（``terminal`` / ``text_file`` …）= 授予该域**全部动作**；
- 历史细粒度名（``shell_execute`` / ``read`` …）= 只授予其中一个动作。

后者不是遗留包袱而是白名单里最有用的一档——"只让它跑命令，不让它杀进程"只能这么
表达（匹配逻辑见 ``tool_protocol.tool_matches_allowlist``）。
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass

from app.agent.services.mode_policy import READONLY_TOOLS, TASK_BUILDER_ONLY_TOOLS
from app.agent.services.tool_protocol import (
    LEGACY_TOOL_IDENTITIES,
    MERGED_TOOL_NAMES,
    canonical_tool_identity,
    render_tool_allowlist_name,
)
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    WORKSPACE_WRITE_BASELINE_TOOLS,
)

# 工具描述是写给模型的，动辄几百字；清单里只留一句话，详情本来也不该在这里读。
SUMMARY_MAX = 140

_WHITESPACE = re.compile(r"\s+")

# ``ask_user`` 恒放行（无人值守下它在入口就被短路成默认应答，见 unattended_policy），
# 勾不勾都一样，列出来只会让人以为"不勾就不会问"。
ALWAYS_ALLOWED_NAMES = frozenset({"ask_user"})


@dataclass(frozen=True)
class AllowlistOption:
    """白名单里可以写的一个名字。"""

    name: str
    """写进 ``allowed_tools`` 的字面值。"""

    tool: str
    """归属的领域工具名（分组用；单体工具就是自己）。"""

    effect: str
    """这个名字实际授予什么，例如 ``terminal(action='execute')``。"""

    summary: str
    """所属工具的一句话说明（取自工具自己的描述，给人看）。"""

    baseline: str | None
    """哪个权限档的基线**已经**完整包含它；``None`` = 必须显式勾选。"""


def _summarize(description: str) -> str:
    text = _WHITESPACE.sub(" ", (description or "").strip())
    if len(text) <= SUMMARY_MAX:
        return text
    return text[: SUMMARY_MAX - 1].rstrip() + "…"


def _baseline_of(name: str) -> str | None:
    """这个名字是否已被某个权限档的基线完整覆盖。

    只认名字级的完整覆盖，判据就是裁决用的那两个常量本身
    （``READONLY_TOOLS`` / ``WORKSPACE_WRITE_BASELINE_TOOLS``），不在这里重写一遍规则。

    领域工具名一律算"未覆盖"：授予整个域连写动作一起给，比任何低档基线都宽——
    ``text_file`` 在只读档下确实能读，但勾它给出的是读写全给，说成"基线已含"是误导。
    """
    if name in MERGED_TOOL_NAMES:
        return None
    if name in READONLY_TOOLS:
        return UNATTENDED_PROFILE_READ_ONLY
    if name in WORKSPACE_WRITE_BASELINE_TOOLS:
        return UNATTENDED_PROFILE_WORKSPACE_WRITE
    return None


def unattended_allowlist_options(tools: Mapping[str, str]) -> list[AllowlistOption]:
    """把"模型这一轮能看到的工具"翻成白名单可选项。

    ``tools`` 是 名字 → 描述（调用方从实际 bind 的工具表取，见
    ``api.agent.deps.unattended_tool_surface``）。Task Builder 专属工具与
    ``ask_user`` 不进清单：前者在这个面上根本不存在，后者恒放行。
    """
    bound = {
        name: description
        for name, description in tools.items()
        if name not in ALWAYS_ALLOWED_NAMES and name not in TASK_BUILDER_ONLY_TOOLS
    }
    options = [
        AllowlistOption(
            name=name,
            tool=name,
            effect=render_tool_allowlist_name(name),
            summary=_summarize(description),
            baseline=_baseline_of(name),
        )
        for name, description in bound.items()
    ]
    for legacy_name in LEGACY_TOOL_IDENTITIES:
        canonical, _ = canonical_tool_identity(legacy_name, {})
        if canonical not in bound:
            continue
        options.append(
            AllowlistOption(
                name=legacy_name,
                tool=canonical,
                effect=render_tool_allowlist_name(legacy_name),
                summary=_summarize(bound[canonical]),
                baseline=_baseline_of(legacy_name),
            )
        )
    # 同一个域的条目挨在一起、域名排在它的细粒度名之前：清单是给人扫读的，
    # 顺序不稳会让"上次勾的那个在哪"每次都得重新找。
    options.sort(key=lambda option: (option.tool, option.name != option.tool, option.name))
    return options
