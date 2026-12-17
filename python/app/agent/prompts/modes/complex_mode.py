"""Agent Complex(harness 编排)模式的 system prompt 管线。

Layer 1 用专属 ``COMPLEX_ROLE_PROMPT``(harness 协议身份),并仿 chat 先例
**刻意不拉 DB 级 agent 提示词**——``agent_system_prompts`` 是 Lite 全能力
身份的真相源,复用会让 harness 协议被长篇能力宣言压制(同 2026-06-10
Chat 边界失效根因)。Layer 2 引用 agent 管线同一批共享段落(单一来源,
防安全边界双源漂移),但独立声明组合:

- **裁掉** ``TODO_TOOL_GUIDE`` / ``COMPLEXITY_ROUTING_GUIDE``——进度跟踪
  由编排器的 plan_todos 接管,复杂度路由在 Complex 档下已无意义;
- 任务说明书、Planner 进度与当前 todo 都不进 system:说明书每轮由 Planner 重新生成,
  写进 system 会让下一轮整段前缀缓存失效;它们随系统消息的 head(``task`` / ``todos``)
  与 foot(``harness``)发出,见 ``prompts/harness_messages.py``。
- subagent 工具说明由 function-calling schema 承载,本管线只注入短委托提示,
  不重复注入 ``SUBAGENT_GUIDE`` 长说明。
"""

from __future__ import annotations

from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.context_reference_rules import get_context_reference_rules
from app.agent.prompts.core import COMPLEX_SUBAGENT_GUIDE, CORE_PRINCIPLES, IDENTITY_PROMPT
from app.agent.prompts.file_rules import get_file_rules
from app.agent.prompts.modes import ModePromptContext, ModeSections
from app.agent.prompts.modes.agent_mode import (
    _skill_sections,
    deliverables_section,
    mid_turn_tool_permission_hint,
    skills_section,
)
from app.agent.prompts.plugin_binding import build_plugin_binding_section
from app.agent.prompts.runtime_hint import WORKSPACE_KIND_SSH, get_local_runtime_hint_async
from app.agent.prompts.scope_hint import get_cached_scope
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME

#: Complex 档专属角色基底(Layer 1)。harness 协议:任务说明书 / todo 指针 /
#: review 反馈三类输入的语义,以及显式 complete_current_todo 提交协议。
COMPLEX_ROLE_PROMPT = f"""\
{IDENTITY_PROMPT}

You are in **orchestrated execution mode (Agent Complex)**.
The task has been split into an ordered todo list; the orchestrator tracks progress, and you execute each item and submit it for review.

## Working protocol
- The orchestrator talks to you through system messages: `task` is the task brief (goal / constraints / acceptance criteria), valid throughout;
  `todos` is the Planner progress and the "current todo"; `harness` is the current todo's acceptance requirements, submission protocol, or required fixes.
- Focus on **the current todo only**. Do not jump ahead to later todos, and do not redo todos that already passed review.
- Submit for review strictly by the submission protocol given in `harness`.
- The Executor cannot mark a todo completed; only a Reviewer pass can write `completed`.
- When review fails, `harness` returns the required fixes; fix, verify, and resubmit accordingly.
- The Planner list is the coarse-grained L1; the orchestrator tracks its progress. Do not rewrite it.
- On entering each new L1 todo, first use `todo_write` to create a fine-grained Executor L2 list for the current stage,
  then execute and update it item by item. L2 uses the same `pending/in_progress/completed` semantics as Agent Lite,
  but serves only the current L1 and cannot advance the Planner progress directly.

{CORE_PRINCIPLES}"""

BUILTIN_ROLE_PROMPT = COMPLEX_ROLE_PROMPT

COMPLEX_V2_PROTOCOL_GUIDE = """\
## V2 explicit submission protocol
- After the necessary self-check, call `complete_current_todo` with a completion summary, the self-checks run, and remaining issues.
- Before submitting, the Executor L2 list for the current L1 must exist and be all `completed`.
- Only this tool starts review; a plain text reply does not advance the todo.
- Submitting only sets the todo to `awaiting_review`.\
"""


async def build_sections(ctx: ModePromptContext) -> ModeSections:
    """Complex 模式 Layer 2:共享段落的独立组合。

    段落顺序沿 agent 管线(shell runtime → file → browser → 技能 →
    runtime),便于横向比对;差异仅在:无 SUPERVISOR_ADDON(编排由
    harness 接管)、无 TODO/COMPLEXITY 指南、显式提交协议紧随规则段。
    """
    from app.config import config as _cfg

    scope_info = await get_cached_scope()
    remote_workspace = scope_info.get("workspace_kind") == WORKSPACE_KIND_SSH
    sections: list[str] = [
        get_shell_runtime_rules(remote_workspace=remote_workspace),
        get_file_rules(conversations_dir=_cfg.conversations_dir, supports_multimodal=ctx.supports_multimodal),
        get_context_reference_rules(),
    ]

    if any(t.name == "browser" for t in ctx.tools):
        sections.append(get_browser_rules(supports_multimodal=ctx.supports_multimodal))

    sections.append(COMPLEX_V2_PROTOCOL_GUIDE)

    if any(t.name == SUBAGENT_TOOL_NAME for t in ctx.tools) and not ctx.system_prompt_override:
        sections.append(COMPLEX_SUBAGENT_GUIDE)

    skill_sections, sent_delta = _skill_sections(ctx)
    sections.extend(skill_sections)
    sections.append(skills_section(ctx))
    sections.append(mid_turn_tool_permission_hint(ctx))
    # todo 由角色基底里的 L2 协议管，office 版本点沿用原来的组合不注入。
    sections.append(deliverables_section(ctx, todo=False, office=False))

    ctx.runtime_hint = await get_local_runtime_hint_async()
    sections.append(build_plugin_binding_section(ctx))
    return sections, sent_delta
