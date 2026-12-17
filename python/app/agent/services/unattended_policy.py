"""无人值守(unattended)自动裁决策略——任务中心 agent 节点专用。

设计真源 ``docs/task/自动化任务中心设计.md`` §9.2:无人值守执行**绝不阻塞
等人**,三个卡点全部在此单点裁决:

1. **工具审批**:按节点预声明的权限档(``unattended_profile``)+ 工具白名单
   (``allowed_tools``)自动通过/立即拒绝,不 dispatch SSE、不等 300s
   (接线点:``tool_permissions.request_approval`` 入口一处分派 +
   ``tool_node._run_one`` 白名单守门);
2. **ask_user 短路**:立即返回默认应答,不 dispatch、不等 120s(接线点:
   ``ask_user_tool.ask_user`` 入口读 ``current_unattended`` ContextVar);
3. **越界即失败**:白名单外工具直接拒绝并记录,agent 需自行换路或失败。

权限档语义(仿 Codex sandbox 分级,常量枚举):

- ``read-only``:只读工具(``mode_policy.READONLY_TOOLS`` 同源);
- ``workspace-write``:读 + workspace 内写(file_create / file_modify);
  shell / 浏览器自动化不在基线内,需显式白名单;
- ``full``:全量放行(保存定时任务时前端二次确认)。

本模块与 ``mode_policy`` 同纪律:不依赖 ``app.config`` / langchain 运行时,
仅常量 + 纯判定 + ContextVar,便于单测与被 api/ agent/ 共同引用。
"""

from __future__ import annotations

from collections.abc import Mapping
from contextvars import ContextVar
from typing import Any

from app.agent.services.chat_action_scope import is_action_scoped_read
from app.agent.services.focus_risk import focus_risk_reason
from app.agent.services.memory_write_protocol import is_memory_write, is_thread_memory_write
from app.agent.services.mode_policy import READONLY_TOOLS
from app.agent.services.tool_protocol import (
    TEXT_FILE_TOOL,
    canonical_tool_identity,
    is_browser_login_sharing_toggle,
    is_knowledge_write,
    is_readonly_tool_call,
    is_text_file_write,
    tool_matches_allowlist,
)
from app.agent.services.unattended_constants import (
    ISSUE_UNATTENDED_ACTIONS,
    ISSUE_UNATTENDED_PROFILES,
    KNOWLEDGE_UNATTENDED_KNOWN_ACTIONS,
    KNOWLEDGE_WRITE_UNATTENDED_PROFILES,
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    VALID_UNATTENDED_PROFILES,
)
from app.agent.subagent_runtime.constants import WRITE_REPORT_TOOL_NAME
from app.cli.install_constants import CLI_INSTALL_TOOL_NAME
from app.knowledge.constants import ACTION_CREATE, KNOWLEDGE_READ_ACTIONS, KNOWLEDGE_TOOL_NAME
from app.mcp.install_constants import MCP_INSTALL_TOOL_NAME
from app.mcp.naming import is_mcp_tool_name
from app.tools.conversation_constants import is_conversation_create
from app.tools.deferred_tool_constants import DEFERRED_META_TOOL_NAMES
from app.tools.issue_constants import ISSUE_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_READONLY_ACTIONS, PLUGIN_WORKSPACE_TOOL_NAME
from app.tools.rule_proposal_constants import RULE_PROPOSAL_TOOL_NAME
from app.tools.schedule_constants import SCHEDULE_TOOL_NAMES

# 权限档取值与按档放行的动作集合在 unattended_constants（11-23 拆出），这里导入即重新导出，既有引用方不变。

# workspace-write 档在只读基线上追加的写工具(shell / 浏览器自动化不进
# 基线:写盘启发式对 shell 是黑盒,须显式白名单或 full 档)。
WORKSPACE_WRITE_BASELINE_TOOLS: frozenset[str] = frozenset({TEXT_FILE_TOOL, "file_create", "file_modify"})

# ask_user 短路时返回给 agent 的默认应答(§9.2:无人可问,自行决策)。
ASK_USER_UNATTENDED_ANSWER = (
    "当前为无人值守自动执行模式，没有用户在场回答问题。"
    "请基于任务目标自行做出合理决策并继续；若确实无法继续，请说明原因并结束。"
    "决策约束：保存路径、输出目录等已有设定一律保持不变，"
    "产物继续用相对路径写入当前默认工作目录，禁止自行更换保存位置。"
)

# 越界工具的拒绝回执模板({tool} 为工具名)。
UNATTENDED_BLOCKED_TEMPLATE = (
    "Error: 无人值守模式下工具 {tool} 不在本任务预声明的权限范围内，已拒绝执行。"
    "请改用白名单内的工具完成任务，或说明无法完成的原因。"
)

# ---- 硬例外：无论权限档、白名单如何都不自动放行的调用(错误码登记见 docs/error-codes.md) ----
UNATTENDED_HARD_EXCEPTION_BLOCKED = "UNATTENDED_HARD_EXCEPTION_BLOCKED"
# kind 取值与确认门硬例外卡分类同名(test_tool_confirm_task_mode_exceptions.HARD_EXCEPTIONS)。
HARD_EXCEPTION_BROWSER_LOGIN_SHARING = "browser_login_sharing"
HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL = "focus_high_risk_shell"
UNATTENDED_HARD_EXCEPTION_KINDS: frozenset[str] = frozenset(
    {HARD_EXCEPTION_BROWSER_LOGIN_SHARING, HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL}
)
# 硬例外拒绝回执模板(沿用越界回执的「Error: 无人值守模式下工具 …」句式,前缀带码与 kind)。
UNATTENDED_HARD_EXCEPTION_TEMPLATE = (
    "Error: [{code}] kind={kind} 无人值守模式下工具 {tool} 的这次调用必须由用户当场确认，"
    "任何权限档或白名单都不会自动放行，已拒绝执行。"
    "请跳过这一步继续完成其余工作，或说明需要用户回来处理的原因。"
)

# metadata 键名(invocation → tool_node → 审批入口的传导契约)。
META_UNATTENDED = "unattended"
META_UNATTENDED_PROFILE = "unattended_profile"
META_UNATTENDED_ALLOWED_TOOLS = "unattended_allowed_tools"
# 无人值守轮次里后台子代理的结论由宿主认领并唤醒下一轮（渠道回路）。没有这个承诺的
# 无人值守运行（任务中心节点等）结论无人送达，子代理只能同步跑。
META_HOST_BACKGROUND_WAKE = "host_background_wake"

# ask_user 无法接收 RunnableConfig,经 ContextVar 传导(prepare_invocation
# 每请求 set,与 current_thread_id 同一收敛点)。
current_unattended: ContextVar[bool] = ContextVar("current_unattended", default=False)


def resolve_unattended_profile(value: str | None) -> str:
    """非法 / 缺省回落最小权限档 ``read-only``(默认拒绝优于默认放行)。"""
    return value if value in VALID_UNATTENDED_PROFILES else UNATTENDED_PROFILE_READ_ONLY


def unattended_hard_exception_kind(
    tool_name: str,
    tool_input: Mapping[str, Any] | None = None,
    metadata: Mapping[str, Any] | None = None,
) -> str:
    """必须由用户当场确认、无人值守一律拒绝的调用返回 kind,否则空串。

    登录态共享开关只看调用本身;专注模式高危命令还要 metadata 里的专注标记(判定复用
    ``focus_risk``),缺 metadata 时不判。
    """
    if is_browser_login_sharing_toggle(tool_name, tool_input):
        return HARD_EXCEPTION_BROWSER_LOGIN_SHARING
    if focus_risk_reason(tool_name, tool_input, metadata or {}):
        return HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL
    return ""


def is_tool_allowed_unattended(
    tool_name: str,
    profile: str | None,
    allowed_tools: list[str] | frozenset[str] | None,
    tool_input: dict | None = None,
) -> bool:
    """无人值守下该工具是否放行(守门与审批自动裁决共用同一判定)。

    优先级:显式白名单 > 权限档基线。``ask_user`` 恒放行——其本体已在
    入口短路为默认应答,不会真的等人。延迟调用的元工具恒放行:``tool_search`` 只读定义,
    ``call_deferred_tool`` 在执行前已解包成真实工具,到这里只剩参数不合法的用法回执。
    """
    if tool_name == "ask_user" or tool_name in DEFERRED_META_TOOL_NAMES:
        return True
    # MCP 工具交给 mcp_adapter：白名单外回 LOCAL_MCP_APPROVAL_REQUIRED，档位与破坏性由宿主判定（MCP 设计 §10.6）。
    if is_mcp_tool_name(tool_name):
        return True
    # researcher 的交付工具：只写宿主按「对话 + worker」算出的那一份报告，碰不到工作区，
    # 只读档里也放行；否则无人值守任务里的 researcher 永远交不出报告。
    if tool_name == WRITE_REPORT_TOOL_NAME:
        return True
    # 对话定时：list / delete 只碰本对话自己的定时项，各档都放行；create 也放进门，由确认门回
    # SCHEDULE_UNATTENDED_FORBIDDEN（同 conversation create：让模型分清“权限不够”与“此刻没人能确认”）。
    if tool_name in SCHEDULE_TOOL_NAMES:
        return True
    if tool_name == PLUGIN_WORKSPACE_TOOL_NAME:
        action = str((tool_input or {}).get("action") or "")
        if action in PLUGIN_WORKSPACE_READONLY_ACTIONS:
            return True
    resolved = resolve_unattended_profile(profile)
    # 硬例外先于白名单与 full 档:任何档都不放行(专注高危命令需 metadata,在 decide_approval_from_metadata 判)。
    if unattended_hard_exception_kind(tool_name, tool_input):
        return False
    if tool_name == RULE_PROPOSAL_TOOL_NAME:
        return False
    # 安装 MCP / CLI 必须有人在场批准；工具本体也会先自检，这里是兜底。
    if tool_name in (MCP_INSTALL_TOOL_NAME, CLI_INSTALL_TOOL_NAME):
        return False
    if is_conversation_create(tool_name, tool_input):
        # 新建对话必须由在场用户确认：无人值守干不了这件事，但也不套用通用的「越界」回执，
        # 放它进门由工具本体返回 conversation_create_unattended——模型才能分清“权限不够”
        # 与“此刻没人能确认”。
        return True
    # 会话级记忆只影响任务自己这个对话（与对话历史同档），各档都放行。
    if is_thread_memory_write(tool_name, tool_input):
        return True
    # 持久化记忆不能由低权限档通过宽泛 allowlist 提权；只有保存任务时已二次确认的
    # full profile 可无人值守写入。
    if is_memory_write(tool_name, tool_input):
        return resolved == UNATTENDED_PROFILE_FULL
    # 云端知识库写入按档位：可写工作区 / 完全档自动执行，只读档拒绝（11-23 用户定，原为任何档都拒）。
    if is_knowledge_write(tool_name, tool_input):
        return resolved in KNOWLEDGE_WRITE_UNATTENDED_PROFILES
    knowledge_name, knowledge_action = canonical_tool_identity(tool_name, tool_input)
    if (knowledge_name, knowledge_action) == (KNOWLEDGE_TOOL_NAME, ACTION_CREATE):
        # 新建文档同样按档放开（11-23 用户定）；只读档照旧只认任务白名单显式列出（接入方案 §4.3）。
        if resolved in KNOWLEDGE_WRITE_UNATTENDED_PROFILES:
            return True
        return bool(allowed_tools) and tool_matches_allowlist(tool_name, tool_input, frozenset(allowed_tools or ()))
    # 登记之外的知识库动作（删除之类，眼下工具面上没有）一律要人在场确认，full 档也不放行。
    if knowledge_name == KNOWLEDGE_TOOL_NAME and knowledge_action not in KNOWLEDGE_UNATTENDED_KNOWN_ACTIONS:
        return False
    # 能写知识库的档也得能读文档：修改前必须先 read 全文，否则这档放开了也改不动；只读档照旧。
    if knowledge_name == KNOWLEDGE_TOOL_NAME and knowledge_action in KNOWLEDGE_READ_ACTIONS:
        if resolved in KNOWLEDGE_WRITE_UNATTENDED_PROFILES:
            return True
    if tool_name == ISSUE_TOOL_NAME and resolved in ISSUE_UNATTENDED_PROFILES:
        if str((tool_input or {}).get("action") or "") in ISSUE_UNATTENDED_ACTIONS:
            return True
    if allowed_tools:
        if tool_matches_allowlist(tool_name, tool_input, frozenset(allowed_tools)):
            return True
    if resolved == UNATTENDED_PROFILE_FULL:
        return True
    if tool_name in READONLY_TOOLS and (
        tool_name not in {"text_file", "memory", "office", "conversation"}
        or is_readonly_tool_call(tool_name, tool_input)
    ):
        return True
    # knowledge 等读写混合工具只放行按动作登记的只读动作（云盘 drive_list / drive_read 等）。
    if is_action_scoped_read(tool_name, tool_input):
        return True
    if resolved == UNATTENDED_PROFILE_WORKSPACE_WRITE:
        return tool_name in WORKSPACE_WRITE_BASELINE_TOOLS and is_text_file_write(
            tool_name,
            tool_input,
        )
    return False


def unattended_blocked_message(
    tool_name: str,
    tool_input: Any = None,
    metadata: Mapping[str, Any] | None = None,
) -> str:
    """越界拒绝回执(供 tool_node 构造 ToolMessage)。硬例外带码与 kind,其余沿用原文。"""
    args = tool_input if isinstance(tool_input, Mapping) else None
    kind = unattended_hard_exception_kind(tool_name, args, metadata)
    if kind:
        return UNATTENDED_HARD_EXCEPTION_TEMPLATE.format(
            code=UNATTENDED_HARD_EXCEPTION_BLOCKED,
            kind=kind,
            tool=tool_name,
        )
    return UNATTENDED_BLOCKED_TEMPLATE.format(tool=tool_name)


def is_unattended_metadata(metadata: dict | None) -> bool:
    """从 RunnableConfig metadata 读无人值守标志(审批入口分派用)。"""
    return bool((metadata or {}).get(META_UNATTENDED, False))


def decide_approval_from_metadata(
    metadata: dict | None,
    tool_name: str,
    tool_input: dict | None = None,
) -> bool:
    """无人值守下的审批自动裁决:硬例外 → 拒绝;白名单/档内 → 通过;越界 → 立即拒绝。"""
    md = metadata or {}
    if unattended_hard_exception_kind(tool_name, tool_input, md):
        return False
    return is_tool_allowed_unattended(
        tool_name,
        md.get(META_UNATTENDED_PROFILE),
        md.get(META_UNATTENDED_ALLOWED_TOOLS) or [],
        tool_input,
    )
