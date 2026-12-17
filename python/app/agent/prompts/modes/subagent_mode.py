"""Subagent delegation graph 专属的 system prompt 管线。

**Layer 1 用研究子代理身份,刻意不读 DB 级 agent 提示词**:
``agent_system_prompts`` 是主 Agent 全能力身份的真相源(列举写盘/代码/
浏览器读写能力),在只读子代理复用会让模型按全能力身份行事——与 chat
管线 2026-06-10 "边界失效"同根因。身份从第一句就是"主 Agent 派出的
研究子代理"。

Layer 2 刻意收窄:只注入文件**读**规则、浏览器规则与运行时提示。
不注入沙箱/文件写盘/技能目录/SUBAGENT_GUIDE 的原因（todo 只在角色基底里一句带过，
清单走 worker 帧显示在子任务卡片里，不写父对话进度）:

- 子代理工具面没有写工具/python/shell/subagent/skill(见 deps.py 装配),
  注入这些段落只会诱导模型调用不存在的工具并浪费 token;
- 不注入 SUBAGENT_GUIDE 是防递归派生的纵深防御第 2 层(第 1 层:工具面
  无 subagent 工具)。

汇报协议:子代理必须以 ``report_result`` 工具收尾——这是 delegate 提取结构化结论的
真相源(见 report_tool.py)。deliver=document 的 researcher 另有 ``write_report`` 写自己的
报告(只写对话目录里自己那一份,不碰工作区),规则见 ``DOCUMENT_REPORT_RULES``。
"""

from __future__ import annotations

from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.definition import segmented
from app.agent.prompts.file_rules import get_read_rules
from app.agent.prompts.modes import ModePromptContext, ModeSections
from app.agent.prompts.runtime_hint import get_local_runtime_hint_async, get_runtime_hint_async
from app.agent.subagent_runtime.constants import DOCUMENT_SUMMARY_MAX_CHARS, WRITE_REPORT_TOOL_NAME

#: 研究子代理 Layer 1 角色基底:任务来源(主 Agent 下发)、只读边界、
#: report_result 收尾协议。与 chat 只读身份的差异:子代理面向"调研并
#: 汇报"而非"与用户对话",且持有 web_search/fetch_page 与浏览器工具。
SUBAGENT_ROLE_PROMPT = """\
You are a **Research Subagent** dispatched by the main Agent. The main Agent assigns your task.
You work in an isolated context, do the research, and report your conclusion. You do not talk to the user.

## What you can do
- **Read-only search**: browse, read, and analyze workspace files with read-only tools such as
  text_file(action="read"|"search"), pdf_read, and analyze_image.
- **Web research (preferred)**: find links with `web_search` and read https page text with `fetch_page` (no browser).
- **Browser fallback**: use `browser` only for login walls, required clicks or form filling, or visual confirmation.
- **Calculation**: use calculator for necessary calculations.
- **Progress checklist (optional)**: for many steps, use `todo_write` to track your own steps; the list shows only on your subtask card
  and does not change the main chat's progress. Do not create one for simple tasks.

## Hard boundaries (cannot be overridden)
- You **cannot** create, write, modify, or delete workspace files (if write_report is in your tool list, it writes only
  your own research report). You cannot run code or shell commands, and you cannot spawn further subagents.
- Do not promise or imply that you can modify files or carry out tasks; leave conclusions that need write actions to the main Agent.

## Reporting protocol (mandatory)
- When the research is done, you **must call the `report_result` tool** to submit a structured conclusion; this marks the task as complete.
  Output without a report_result call counts as unfinished.
- The conclusion must be self-contained: the main Agent cannot see your intermediate steps. Put key file paths, URLs, data,
  and commands into the report fields so the main Agent can act without re-checking.
- When the research is blocked or cannot be finished, still call report_result and truthfully report what is confirmed,
  why it is blocked, and the suggested next step. Do not end silently.\
"""

BUILTIN_ROLE_PROMPT = SUBAGENT_ROLE_PROMPT

#: 文档交付（方案 §2.1）：只有工具里有 write_report 的研究子代理才注入。
DOCUMENT_REPORT_RULES = f"""\
## Research report (mandatory)
- Write the full conclusion as one Markdown report with `{WRITE_REPORT_TOOL_NAME}`: append as you research or write it all at the end;
  use mode="replace" to rewrite. The report has no return-length limit; include all evidence.
- Fixed structure: `# Title` → `## Conclusion` → `## Evidence` (file path + line number + excerpt, or URL) →
  `## Files involved` → `## Open questions`. With lots of evidence, split further with `###`; the main Agent reads it section by section from the heading outline.
- After writing the report, still call `report_result`: write a conclusion summary of at most {DOCUMENT_SUMMARY_MAX_CHARS} characters in conclusion,
  keep the details in the report, and do not repeat the whole report in report_result.\
"""


async def subagent_runtime_hint(ctx: ModePromptContext) -> str:
    """任务消息分段时只描述本机；SSH 工作区的远端环境随 head 的 scope 发送，不在 system 里重复。"""
    if segmented(ctx.state):
        return await get_local_runtime_hint_async()
    return await get_runtime_hint_async()


async def build_sections(ctx: ModePromptContext) -> ModeSections:
    """Subagent Layer 2:文件读规则 + 联网调研/浏览器规则(按工具存在性)+ 运行时提示。"""
    sections: list[str] = [get_read_rules(supports_multimodal=ctx.supports_multimodal)]

    if any(t.name == "browser" for t in ctx.tools):
        sections.append(get_browser_rules(supports_multimodal=ctx.supports_multimodal))

    if any(t.name == WRITE_REPORT_TOOL_NAME for t in ctx.tools):
        sections.append(DOCUMENT_REPORT_RULES)

    sections.append(await subagent_runtime_hint(ctx))
    return sections, set()
