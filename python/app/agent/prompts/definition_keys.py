"""Definition 分段的 head / foot 键名（方案 §4.1、§4.3）。

键名是模型看到的协议字面量，也是 definitionState 的存储键；各处一律引用这里的常量，
改名时只改一处，免得书写端与比较端各写各的字面量而悄悄对不上。
"""

from __future__ import annotations

import re
from collections.abc import Iterable

HEAD_TIME = "time"
HEAD_SCOPE = "scope"
HEAD_INSTRUCTIONS = "instructions"
HEAD_PREFERENCES = "preferences"
HEAD_MODE = "mode"
HEAD_SUBAGENTS = "subagents"
HEAD_PLUGINS = "plugins"
#: 待确定表规则（提问归属方案 §3.1），快照键，排在 plugins 之后。
HEAD_QUESTION_RULES = "question_rules"
#: 协作对话（方案 §6.2）：主导对话名下的协作对话、协作对话所挂的主导对话（宿主下发）。
HEAD_CO_CONVERSATIONS = "co_conversations"
HEAD_LEAD_CONVERSATION = "lead_conversation"
#: 改名前的两个键：恒为空，模型看过的在升级首轮写一次清空；排在新键之前，同一条 head 里先清旧键。
HEAD_LEGACY_SUB_CONVERSATIONS = "sub_conversations"
HEAD_LEGACY_MAIN_CONVERSATION = "main_conversation"
HEAD_SKILLS = "skills"
HEAD_TODOS = "todos"
#: 会话级记忆（scope thread）：只属于本对话的条目，压缩后原样补发，不进 system 前段。
HEAD_THREAD_MEMORY = "thread_memory"
HEAD_OPENNOW = "opennow"
HEAD_RECENT_EDITS = "recent_edits"
HEAD_FOCUS = "focus"
#: CI/CD 对话绑定仓库的每轮 CI/CD 状态（宿主下发，方案 §13.2）。
HEAD_CICD = "cicd"
#: 本地 MCP 的服务器级索引与使用说明（MCP 设计 §12.3、§12.5）。
HEAD_MCP = "mcp"
#: 本地 CLI 的可用名单与调用说明（0.4.5 W4a；宿主 `/secure/cli/index`）。
HEAD_CLI_INDEX = "cli_index"
HEAD_TASK = "task"
#: 本人待办计数（0.4.7 P7；宿主 `/secure/issue/inbox/summary`）：只有「待接受 / 逾期」两个数。
HEAD_INBOX = "inbox"
HEAD_HOOKS = "hooks"
HEAD_REFERENCES = "references"
HEAD_INTERRUPT = "interrupt"
#: 独立子代理的消息里 body 的来源：主 Agent 下发（main）还是用户直接输入（user）。
HEAD_FROM = "from"
FROM_MAIN = "main"
FROM_USER = "user"

FOOT_REQUESTED_SKILLS = "requested_skills"
#: 输入框「/」点名的插件 / MCP / CLI 及其可用性（只列名字与用法，不展开正文）。
FOOT_REQUESTED_CAPABILITIES = "requested_capabilities"
#: 输入框「/」召唤的能力合集：包名、未放行的 Skill、云端知识库文件夹（成员已展开进上面两个键）。
FOOT_REQUESTED_PACK = "requested_pack"
#: 输入框里 @ 的同事（带 uuid 的 chip）与「给他看 / 让他做」的选法；名字按不可信文本写。
FOOT_MENTIONED_COLLEAGUES = "mentioned_colleagues"
FOOT_PLAN = "plan"
FOOT_NOTICE = "notice"
FOOT_HARNESS = "harness"
FOOT_SUBAGENT_RESULTS = "subagent_results"
#: 子代理运行中收到的插话（子代理侧，方案 §2.2）。
FOOT_SUBAGENT_STEER = "subagent_steer"
#: 用户在主对话运行中插的话（排队消息 ↑，在工具 → 思考之间注入）。
FOOT_USER_STEER = "user_steer"
#: 子代理向主 Agent 的提问（主 Agent 侧轮内送达，方案 §2.5）。
FOOT_SUBAGENT_QUESTION = "subagent_question"
#: 用户直接与子代理对话的同步提示（主 Agent 下一条用户消息，方案 §2.3）。
FOOT_SUBAGENT_USER_DIALOG = "subagent_user_dialog"
#: 其他对话的 Agent 发来的 `<peer-message>`（跨对话通信方案 §5）。
FOOT_PEER_MESSAGE = "peer_message"
#: 问题表回传轮的问题原文与出处（问题表设计 §6.3）；回答本身在 body。
FOOT_QUESTION_ANSWERS = "question_answers"
#: 用户点了插件暂停卡片的「继续」（Q312 乙）；正文是宿主常量拼接，没有 body。
FOOT_PLUGIN_RESUME = "plugin_resume"
FOOT_FORK = "fork"
FOOT_PLUGIN_GUARD = "plugin_guard"
FOOT_CONTEXT_RESET = "context_reset"

#: head 键白名单，也是书写顺序。
HEAD_KEYS: tuple[str, ...] = (
    HEAD_TIME,
    HEAD_SCOPE,
    HEAD_INSTRUCTIONS,
    HEAD_PREFERENCES,
    HEAD_MODE,
    HEAD_SUBAGENTS,
    HEAD_PLUGINS,
    HEAD_QUESTION_RULES,
    HEAD_LEGACY_SUB_CONVERSATIONS,
    HEAD_LEGACY_MAIN_CONVERSATION,
    HEAD_CO_CONVERSATIONS,
    HEAD_LEAD_CONVERSATION,
    HEAD_SKILLS,
    HEAD_TODOS,
    HEAD_THREAD_MEMORY,
    HEAD_OPENNOW,
    HEAD_RECENT_EDITS,
    HEAD_FOCUS,
    HEAD_CICD,
    HEAD_MCP,
    HEAD_CLI_INDEX,
    HEAD_TASK,
    HEAD_INBOX,
    HEAD_HOOKS,
    HEAD_REFERENCES,
    HEAD_INTERRUPT,
    HEAD_FROM,
)
#: foot 键白名单，也是书写顺序。
FOOT_KEYS: tuple[str, ...] = (
    FOOT_REQUESTED_SKILLS,
    FOOT_REQUESTED_CAPABILITIES,
    FOOT_REQUESTED_PACK,
    FOOT_MENTIONED_COLLEAGUES,
    FOOT_PLAN,
    FOOT_NOTICE,
    FOOT_HARNESS,
    FOOT_SUBAGENT_RESULTS,
    FOOT_SUBAGENT_STEER,
    FOOT_USER_STEER,
    FOOT_SUBAGENT_QUESTION,
    FOOT_SUBAGENT_USER_DIALOG,
    FOOT_PEER_MESSAGE,
    FOOT_QUESTION_ANSWERS,
    FOOT_PLUGIN_RESUME,
    FOOT_FORK,
    FOOT_PLUGIN_GUARD,
    FOOT_CONTEXT_RESET,
)
#: 本轮有就发、不跨轮继承的 head 键，不计入 definitionState。
UNTRACKED_HEAD_KEYS: frozenset[str] = frozenset({HEAD_TIME, HEAD_REFERENCES, HEAD_INTERRUPT, HEAD_FROM})
#: 周期开始时写进 system 快照段的 head 键；周期内只有相对快照变了才写进 head（方案 §5.2）。
SNAPSHOT_HEAD_KEYS: tuple[str, ...] = (HEAD_PREFERENCES, HEAD_SUBAGENTS, HEAD_PLUGINS, HEAD_QUESTION_RULES)
#: 已退役、只写清空的 head 键（不含 `hooks`，它另有 hook 键迁移语义）。
RETIRED_HEAD_KEYS: tuple[str, ...] = (HEAD_LEGACY_SUB_CONVERSATIONS, HEAD_LEGACY_MAIN_CONVERSATION)

#: 已启用的 hook 各写一个 head 键 `hook.<hook_id>`（收尾方案 §4.2）。hook_id 的约束与
#: `hooks.registry` 相同，造不出顶格伪键或标签；书写时排在固定键 `hooks` 的位置、按键名排序。
#: 固定键 `hooks` 留在白名单里只为折叠旧历史：发过它的对话会写一次清空。
HOOK_HEAD_KEY_PREFIX = "hook."
#: 每轮最多几个 hook 键；超出的按 hook 优先级丢弃。
HOOK_HEAD_KEYS_MAX = 8
#: 单个 hook 键的取值上限，沿用 `ContextPatch.content`。
HOOK_HEAD_VALUE_MAX = 4000
_HOOK_HEAD_KEY_RE = re.compile(rf"^{re.escape(HOOK_HEAD_KEY_PREFIX)}[a-z0-9][a-z0-9._-]{{0,119}}$")


def is_hook_head_key(key: str) -> bool:
    return bool(_HOOK_HEAD_KEY_RE.fullmatch(key))


def hook_head_key(hook_id: str) -> str:
    key = f"{HOOK_HEAD_KEY_PREFIX}{hook_id}"
    if not is_hook_head_key(key):
        raise ValueError(f"invalid hook_id for a head key: {hook_id!r}")
    return key


def is_head_key(key: str) -> bool:
    return key in HEAD_KEYS or is_hook_head_key(key)


def ordered_head_keys(keys: Iterable[str]) -> tuple[str, ...]:
    """书写顺序：全部固定键，`hook.<id>` 按键名排序插在 `hooks` 之后；不合法的键不在其中。"""
    hooks = sorted({key for key in keys if is_hook_head_key(key)})
    at = HEAD_KEYS.index(HEAD_HOOKS) + 1
    return (*HEAD_KEYS[:at], *hooks, *HEAD_KEYS[at:])
