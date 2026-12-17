"""按会话模式解耦的 system prompt Layer-2 构建管线。

每个模式一个独立模块(`agent_mode.py` / `chat_mode.py`),各自声明本模式
注入哪些段落、按什么条件注入——互不掺杂 if-mode 分支。PromptBuilder 只保留
模式无关的共享框架(Layer 1 基底 + 长期记忆 + Layer 3 模型特性),Layer 2
全部经 `build_mode_sections` 分发到模式模块。

新增模式(如 Agent 深度/harness)时:新建 `<mode>_mode.py` 实现
`build_sections(ctx)` 并在 `_SECTION_BUILDERS` 登记一行即可,不动既有模式。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from app.agent.prompts.core import SAFETY_GUARD
from app.agent.prompts.resolver import PromptResolver, ResolvedPromptSlot
from app.agent.services.mode_policy import (
    PIPELINE_AGENT,
    PIPELINE_CHAT,
    PIPELINE_COMPLEX,
    PIPELINE_SUBAGENT,
    PIPELINE_SUBAGENT_OPERATOR,
    PIPELINE_TASK_BUILDER,
    resolve_prompt_pipeline,
)
from app.agent.team.constants import PIPELINE_TEAM
from app.agent.team.policy import team_from

if TYPE_CHECKING:
    from app.agent.state import AgentState
    from app.llm.engine import LLMEngine
    from app.primitives.tools import BaseTool
    from app.skills.registry import SkillRegistry


@dataclass(slots=True)
class ModePromptContext:
    """模式管线的输入:state / 工具 + PromptBuilder 持有的共享资源。

    - `tools`:**bind 后实际可用**的工具列表(chat 模式下已过滤),模式
      模块据此做工具存在性条件注入,天然不会引导模型调不可用工具;
    - `build_skill_catalog`:PromptBuilder 的技能目录构建(带预算降级),
      以回调注入避免模式模块反向依赖 builder 实例;
    - `engine`:供 `PromptResolver` 拉取企业模板(Layer 1 的解析顺序统一在
      resolver,模式模块只提供 `BUILTIN_ROLE_PROMPT` 作为内置兜底);
    - `system_prompt_override`:fork skill 等 override prompt 实例的专属
      system prompt;非空时各模式 Layer 1 以它为基底,且 agent 管线不再
      注入 SUBAGENT_GUIDE(防止子代理递归派生);
    - `pipeline_override`:显式指定管线 id(如 PIPELINE_SUBAGENT),绕过
      `(mode, harness)` 裁决——subagent 子图 state 不携带 mode/harness,
      无法经 resolve_prompt_pipeline 推导出子代理管线,只能显式注入。
    """

    state: AgentState
    tools: list[BaseTool]
    skill_registry: SkillRegistry | None
    build_skill_catalog: Callable[[set[str]], str]
    engine: LLMEngine | None
    system_prompt_override: str | None
    pipeline_override: str | None = None
    #: 当前 agent 模型是否原生支持图片输入（state["model_supports_vision"]）。
    #: file/browser 规则据此分支：可看图时说明截图会作为原生图片块出现、只用
    #: `view_image` 看已有图片；不可看图时保留 analyze_image(s) 说明。与工具面
    #: `filter_tools_by_vision` 共用同一判定，所有管线（agent/complex/chat/subagent/
    #: operator）行为一致。
    supports_multimodal: bool = False
    #: 是否按上下文周期复用 system 快照段；是则用户偏好、插件绑定在快照里，角色基底与模式段不再重复。
    cycle_enabled: bool = False
    #: 本机运行环境行；模式管线写在这里而不是段落里，PromptBuilder 把它放到静态段末尾（延迟工具之后），
    #: 机器或默认 shell 一变只失效它之后的缓存前缀。
    runtime_hint: str = ""
    resolved_slots: list[ResolvedPromptSlot] = field(default_factory=list)
    skill_system_chars: int = 0
    system_skill_names: set[str] = field(default_factory=set)


#: 模式管线返回:(Layer-2 段落列表, 本轮新发送的技能名增量)。
ModeSections = tuple[list[str], set[str]]


def _mode_modules() -> dict[str, object]:
    # 延迟 import:模式模块依赖 prompts 包内 leaf 模块,在包 __init__ 早期
    # 注册会形成部分初始化循环。
    from app.agent.prompts.modes import (
        agent_mode,
        chat_mode,
        complex_mode,
        operator_mode,
        subagent_mode,
        task_builder_mode,
    )
    from app.agent.team import prompt_pipeline as team_mode

    return {
        PIPELINE_TEAM: team_mode,
        PIPELINE_AGENT: agent_mode,
        PIPELINE_CHAT: chat_mode,
        PIPELINE_COMPLEX: complex_mode,
        PIPELINE_SUBAGENT: subagent_mode,
        PIPELINE_SUBAGENT_OPERATOR: operator_mode,
        PIPELINE_TASK_BUILDER: task_builder_mode,
    }


def builtin_role_prompt(pipeline: str) -> str:
    """某条管线的内置 role 正文。

    设置页展示"继承基线"与 `PromptResolver` 的 built-in 兜底共用这一个入口,
    避免前端另抄一份内置正文形成第二真源。
    """
    return _mode_modules()[pipeline].BUILTIN_ROLE_PROMPT  # type: ignore[attr-defined]


#: 按上下文周期复用 system 快照段、并在 system 里说明 definition 分段的管线。
#: 子代理、团队、任务画布不在第一期范围内（方案 §10）。
CYCLE_PIPELINES = frozenset({PIPELINE_AGENT, PIPELINE_COMPLEX, PIPELINE_CHAT})
#: 独立子代理的管线（第五期）：不走周期，但任务消息分段（head 只有 time、scope），system 里同样写分段说明。
SUBAGENT_PIPELINES = frozenset({PIPELINE_SUBAGENT, PIPELINE_SUBAGENT_OPERATOR})


def resolve_pipeline(mode: str | None, state: AgentState, pipeline_override: str | None = None) -> str:
    """管线 id 解析:`(mode, state.harness)` 经 mode_policy 单点裁决。

    harness 从 state 取而非独立参数:PromptBuilder 的调用面保持 mode 一个
    入口,编排维度对调用方透明;子图不注入 harness 键 → 天然回落 Lite。
    `pipeline_override` 优先于裁决:subagent 子图 state 无 mode/harness 可推导,
    由 delegate 显式指定 PIPELINE_SUBAGENT。
    """
    if pipeline_override:
        return pipeline_override
    if team_from(state):
        return PIPELINE_TEAM
    if state.get("task_builder"):
        return PIPELINE_TASK_BUILDER
    return resolve_prompt_pipeline(mode, bool(state.get("harness")))


def _resolve_pipeline(mode: str | None, ctx: ModePromptContext) -> str:
    return resolve_pipeline(mode, ctx.state, ctx.pipeline_override)


async def build_mode_base(mode: str | None, ctx: ModePromptContext) -> list[str]:
    """按管线分发 Layer-1 基底(角色身份);未知/缺省回落 agent(Lite)。

    Layer 1 必须随模式解耦:角色身份是模型自我介绍与能力承诺的真相源,
    若 chat 复用 agent 的全能力身份,只读声明会被长篇能力宣言压制
    (2026-06-10 边界失效复盘);complex 同理,harness 协议身份不能被
    Lite 全能力宣言稀释。
    """
    pipeline = _resolve_pipeline(mode, ctx)
    module = _mode_modules()[pipeline]
    if pipeline == PIPELINE_TASK_BUILDER:
        return await module.build_base(ctx)
    if ctx.system_prompt_override:
        return [SAFETY_GUARD, ctx.system_prompt_override]

    built_in = module.BUILTIN_ROLE_PROMPT  # type: ignore[attr-defined]
    resolved = await PromptResolver(ctx.engine).resolve(pipeline, "role", built_in)
    ctx.resolved_slots.append(resolved)
    # 周期管线的用户偏好在快照段（head 键 preferences），周期内改了不动这里。
    return [SAFETY_GUARD, resolved.base_content if ctx.cycle_enabled else resolved.content]


async def build_mode_sections(mode: str | None, ctx: ModePromptContext) -> ModeSections:
    """按管线分发 Layer-2 构建;未知/缺省回落 agent 管线(向后兼容)。"""
    module = _mode_modules()[_resolve_pipeline(mode, ctx)]
    return await module.build_sections(ctx)
