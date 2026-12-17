"""SubAgent specifications — Deep Agents inspired architecture.

Each SubAgentSpec defines a named subagent with its own description,
prompt pipeline, tools, model, and capability.  The main agent calls the
``subagent_tool`` tool
to delegate work to a specific subagent by name.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.agent.subagent_runtime.constants import (
    DELIVER_DOCUMENT,
    DELIVER_INLINE,
    TIER_DEEP,
    TIER_FAST,
    TIER_STANDARD,
)
from app.primitives.tools import BaseTool
from app.tools.delegate_constants import (
    SUBAGENT_CAPABILITY_OPERABLE,
    SUBAGENT_CAPABILITY_READONLY,
)

# 子代理预设的注册名(subagent 工具的 name 参数取值)。跨 prompt(SUBAGENT_GUIDE)
# 与工具描述引用,单点声明防字面量漂移。
SUBAGENT_QUICK = "quick"
SUBAGENT_RESEARCHER = "researcher"
SUBAGENT_ANALYST = "analyst"
SUBAGENT_OPERATOR = "operator"
SUBAGENT_BUILDER = "builder"


@dataclass
class SubAgentSpec:
    name: str
    description: str
    capability: str = SUBAGENT_CAPABILITY_READONLY
    system_prompt: str = ""
    tools: list[BaseTool] | None = None
    model: str | None = None
    skills: list[str] | None = None
    # prompt 管线 id(mode_policy.PIPELINE_*):非空时子图 PromptBuilder 走
    # 指定管线(替代纯字符串 system_prompt 方案);None 回落 agent 管线。
    pipeline: str | None = None
    # 交付方式(方案 §2.1):inline 结论直接回到主 Agent;document 写报告,只回位置/摘要/目录。
    deliver: str = DELIVER_INLINE
    # 插话(方案 §2.2):运行中接受主 Agent / 用户的补充要求。
    steerable: bool = False
    # 主子对话(§2.5):可 ask_main 提问、交付后接受主 Agent 追问;开启时自动持久化实例。
    dialog: bool = False
    # 用户对话(§2.3):交付后用户可在子代理标签页里续聊;无人值守时强制关闭。
    interactive: bool = False
    # 默认模型档位(§2.6):fast / standard / deep,主 Agent 可用 tier 入参单次覆盖。
    tier: str = TIER_STANDARD

    @property
    def resumable(self) -> bool:
        """交付后还能在同一实例上续跑(主 Agent 追问或用户续聊)。"""
        return self.dialog or self.interactive


class SubAgentRegistry:
    def __init__(self) -> None:
        self._specs: dict[str, SubAgentSpec] = {}

    def register(self, spec: SubAgentSpec) -> None:
        self._specs[spec.name] = spec

    def get(self, name: str) -> SubAgentSpec | None:
        return self._specs.get(name)

    def list_all(self) -> list[SubAgentSpec]:
        return list(self._specs.values())

    def build_catalog(self) -> str:
        if not self._specs:
            return ""
        lines = [f"- {s.name} ({s.capability}{_traits(s)}): {s.description}" for s in self._specs.values()]
        return "\n".join(lines)


def _traits(spec: SubAgentSpec) -> str:
    traits = [
        label
        for label, enabled in (
            ("steerable", spec.steerable),
            ("follow-up", spec.dialog),
            ("user can chat directly", spec.interactive),
        )
        if enabled
    ]
    return f", {', '.join(traits)}" if traits else ""


def create_default_registry(
    research_tools: list[BaseTool] | None = None,
    operator_tools: list[BaseTool] | None = None,
) -> SubAgentRegistry:
    """构建缺省子代理注册表。

    :param research_tools: 研究子代理的受限工具面(只读检索 + 全量浏览器 +
        report_result,由 deps.py 装配)。quick 直接用它,researcher 再加上 write_report。
        None 仅用于测试场景——delegate 会回落 base_tools,生产装配必须显式传入收窄后的列表。
    """
    from app.agent.services.mode_policy import PIPELINE_SUBAGENT, PIPELINE_SUBAGENT_OPERATOR
    from app.agent.subagent_runtime.report_tool import ALL_WRITE_REPORT_TOOLS

    registry = SubAgentRegistry()

    registry.register(
        SubAgentSpec(
            name=SUBAGENT_QUICK,
            capability=SUBAGENT_CAPABILITY_READONLY,
            description=(
                "Quick-lookup subagent: read-only, same tools as researcher, but writes no report; "
                "report_result returns the conclusion directly to the main chat (subject to the return length cap). "
                "Suits short lookups that finish in a few steps, such as finding a definition or checking one config entry."
            ),
            system_prompt="",
            tools=research_tools,
            model=None,
            pipeline=PIPELINE_SUBAGENT,
            deliver=DELIVER_INLINE,
            tier=TIER_FAST,
        )
    )
    registry.register(
        SubAgentSpec(
            name=SUBAGENT_RESEARCHER,
            capability=SUBAGENT_CAPABILITY_READONLY,
            description=(
                "Research subagent: read-only research in an isolated context: file search/reading, "
                "PDF/image analysis, web reading with web_search/fetch_page (HTTPS, no browser), "
                "and full browser interaction (click/type) when needed. "
                "Cannot change workspace files or run code; writes the conclusion as one Markdown report with write_report, "
                "then submits a conclusion summary with report_result. "
                "The main chat receives only the report path, the summary, and a line-numbered outline; read sections by outline for details. "
                "Suits read-only work with lots of intermediate output, such as deep web research or batch file pre-analysis."
            ),
            system_prompt="",
            tools=None if research_tools is None else [*research_tools, *ALL_WRITE_REPORT_TOOLS],
            model=None,
            pipeline=PIPELINE_SUBAGENT,
            deliver=DELIVER_DOCUMENT,
            steerable=True,
            dialog=True,
        )
    )
    registry.register(
        SubAgentSpec(
            name=SUBAGENT_ANALYST,
            capability=SUBAGENT_CAPABILITY_READONLY,
            description=(
                "Analysis assistant: same tools and delivery as researcher (writes a report); "
                "after delivery the user can keep discussing with it in its tab, and you receive the latest conclusion next turn. "
                "Suits research the user also wants to take part in and refine repeatedly."
            ),
            system_prompt="",
            tools=None if research_tools is None else [*research_tools, *ALL_WRITE_REPORT_TOOLS],
            model=None,
            pipeline=PIPELINE_SUBAGENT,
            deliver=DELIVER_DOCUMENT,
            steerable=True,
            dialog=True,
            interactive=True,
        )
    )
    registry.register(
        SubAgentSpec(
            name=SUBAGENT_OPERATOR,
            capability=SUBAGENT_CAPABILITY_OPERABLE,
            description=(
                "Operator subagent: reads, creates, and precisely edits workspace files in an isolated context, "
                "and can run shell commands. Agent chats only; by default it works in a sandbox branch and can run in parallel; "
                'with workspace="direct" it writes the main workspace directly (needs a stable instance_id; one per chat). '
                "Suits well-scoped changes and running commands; has no subagent_tool, skill, or plugin, and must report with report_result."
            ),
            system_prompt="",
            tools=operator_tools,
            model=None,
            skills=[],
            pipeline=PIPELINE_SUBAGENT_OPERATOR,
            steerable=True,
            dialog=True,
        )
    )
    registry.register(
        SubAgentSpec(
            name=SUBAGENT_BUILDER,
            capability=SUBAGENT_CAPABILITY_OPERABLE,
            description=(
                "Branch developer: same tools as operator plus write_report; makes larger changes in a sandbox branch "
                "and writes the design and change notes as a report; after delivery you can follow up, and the user can discuss it in its tab. "
                "Use with branch_create / branch_merge / integration_apply."
            ),
            system_prompt="",
            tools=None if operator_tools is None else [*operator_tools, *ALL_WRITE_REPORT_TOOLS],
            model=None,
            skills=[],
            pipeline=PIPELINE_SUBAGENT_OPERATOR,
            deliver=DELIVER_DOCUMENT,
            steerable=True,
            dialog=True,
            interactive=True,
            tier=TIER_DEEP,
        )
    )
    return registry
