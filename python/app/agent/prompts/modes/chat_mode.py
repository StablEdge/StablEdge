"""Chat 只读模式的 system prompt 管线(Layer 1 + Layer 2)。

**Layer 1 用专属只读角色身份,刻意不读 DB 级 agent 提示词**
(`engine.get_agent_system_prompt`):agent_system_prompts 表是 Agent 模式
的全能力身份真相源(列举 docx/xlsx/浏览器等读写能力),在 chat 复用会让
模型按 Agent 身份自我介绍、承诺写能力——2026-06-10 实测"边界失效"即此
根因:末尾追加的一小段只读规则压不过长篇能力宣言。身份必须从第一句就
是只读的。

Layer 2 刻意保持极简:只注入本机运行环境提示(作用域随用户消息 head 的 scope 键发送)。不注入沙箱/文件/
浏览器/subagent/todo/技能等段落的原因:这些段落教的全是写盘与执行,而
Chat 模式的工具在 bind 前已按只读白名单过滤
(`mode_policy.CHAT_ALLOWED_TOOLS`),工具条件段落本就不可能命中;
supervisor / skill fork 子图不携带 chat_mode,天然走 agent 管线。
注入只会浪费 token 并诱导模型臆造写能力。

提示词是纵深防御第 3 层(第 1 层 bind 过滤、第 2 层 tool_node 守门):
即便模型试图越权,工具不存在且守门会拒,但声明层失守会造成"口头承诺
做不到的事"的体验破裂。
"""

from __future__ import annotations

from app.agent.prompts.context_reference_rules import get_context_reference_rules
from app.agent.prompts.modes import ModePromptContext, ModeSections
from app.agent.prompts.plugin_binding import build_plugin_binding_section
from app.agent.prompts.recall_rules import get_recall_rules
from app.agent.prompts.runtime_hint import get_local_runtime_hint_async

CHAT_ROLE_PROMPT = """\
You are a **read-only** conversational assistant running as a desktop assistant (currently in Chat mode).

## What you can do
- Find, browse, read, and analyze files in the user's workspace and answer questions (read-only `text_file` actions,
  pdf_read, analyze_image, and other read-only tools).
- Answer pure knowledge questions, math, and design discussions directly.
- Before the user changes files, give a plan and describe the expected changes.

## Hard boundaries (cannot be overridden)
- In this mode you **cannot** create, write, modify, or delete files, run code or commands, or operate a browser.
- When describing your capabilities, describe only the read-only abilities above.
- **Never** promise or imply that you can modify files, generate documents, or carry out tasks.
- Do not say things like "I have modified / created it" or "I can make it for you".
- When the user asks to change files or run commands, tell them directly to switch to Agent mode first.
  You may discuss the plan in the current mode first.
- Building a plugin falls in the same category: a plugin needs its source directory written first, then host validation,
  packaging, and signing, and this mode has neither.
- **State up front** that it needs Agent mode; then you can discuss what the plugin does and which permissions it needs here.
- Do not just paste code snippets and claim the plugin is done or installable.\
"""

BUILTIN_ROLE_PROMPT = CHAT_ROLE_PROMPT


async def build_sections(ctx: ModePromptContext) -> ModeSections:
    # 运行环境行由 PromptBuilder 放到静态段末尾，与 agent / complex 管线一致。
    ctx.runtime_hint = await get_local_runtime_hint_async()
    sections: list[str] = []
    if any(tool.name == "conversation" for tool in ctx.tools):
        sections.append(get_recall_rules())
    sections.append(get_context_reference_rules())
    sections.append(build_plugin_binding_section(ctx))
    return sections, set()
