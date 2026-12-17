"""会话模式(Chat / Agent)的工具策略:常量与纯判定。

设计依据 ``docs/mode/Chat只读模式设计.md``:

- ``"agent"``(缺省):现状行为,全量工具,读写均可;
- ``"chat"``:只读会话——工具在 agent_node **bind 前**按白名单过滤
  (模型看不到写工具,不产生"想写被拒"的浪费轮次),tool_node 执行层
  再做一次守门作纵深防御。

白名单采用**显式枚举**(allowlist):新工具默认不进 Chat 模式,
默认拒绝优于默认放行。``shell_execute`` 等执行类工具被排除是因为其
写盘检测是启发式(`file_approval`),Chat 模式必须零信任;``subagent_tool``
子代理与 ``skill`` 被排除是因为子图/技能体内部可调写工具,等于隔离逃逸。

``READONLY_TOOLS`` 与 ``PARALLEL_SAFE_TOOLS`` 的单一来源都在本模块(判定散落
到调用点就会漂移)。两者刻意分开:前者是**权限**口径(谁能看见/放行),后者是
**调度**口径(能不能同时跑),差集只有 ``subagent_tool``——理由见常量处注释。

本模块**不依赖** `app.config` / langchain,仅声明常量与纯判定,便于单测
与被 `api/` / `agent/` 共同引用而不引入 import 环。
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.agent.services import harness_gate as _harness_gate
from app.agent.services.chat_action_scope import CHAT_SCOPED_TOOL_NAMES, CHAT_TOOL_ACTIONS, is_chat_tool_call
from app.agent.services.tool_protocol import (
    CONVERSATION_TOOL,
    MEMORY_TOOL,
    OFFICE_TOOL,
    TEXT_FILE_TOOL,
)
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.task_builder.constants import (
    TASK_BUILDER_MULTI_TASK_TOOLS,
    TASK_BUILDER_ONLY_TOOLS,
    TASK_BUILDER_SHELL_TOOLS,
)
from app.tools.deferred_tool_constants import DEFERRED_META_TOOL_NAMES, DEFERRED_TOOL_SUMMARIES
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME
from app.tools.web_research_constants import WEB_RESEARCH_TOOL_NAMES

if TYPE_CHECKING:
    from app.primitives.tools import BaseTool

from app.tools.harness_tool import HARNESS_COMPLETE_TOOL_NAME
from app.tools.question_constants import QUESTION_TOOL_NAMES as QUESTION_TOOLS  # 是否注册另看 question_scope
from app.tools.view_image_constants import VIEW_IMAGE_TOOL_NAME

# ---- 模式取值(单一来源;契约见 docs/mode/会话模式与自动化任务边界.md §4) ----
MODE_AGENT = "agent"
MODE_CHAT = "chat"
# plan 是请求路由维度的取值(routes 在进图前分叉走规划生成),不参与工具策略;
# 工具策略上 plan 等同 agent(resolve_mode 回落)。
MODE_PLAN = "plan"

# 工具策略维度的合法取值(resolve_mode 用)。
VALID_MODES: frozenset[str] = frozenset({MODE_AGENT, MODE_CHAT})

# ---- prompt 管线 id(prompts/modes/ 注册表键;单一来源) ----
# chat / agent(=Lite)直接复用模式取值;complex 是 agent × harness 的
# 编排管线(Agent Complex 档),不是第三种 mode——工具策略上它仍是 agent。
PIPELINE_CHAT = MODE_CHAT
PIPELINE_AGENT = MODE_AGENT
PIPELINE_COMPLEX = "complex"
# subagent 是委托子图的专属管线:不经 resolve_prompt_pipeline 裁决
# (子图 state 不携带 mode/harness),由 delegate 经 PromptBuilder 的
# pipeline_override 显式指定——研究型子代理的身份/规则面与四类主管线均不同。
PIPELINE_SUBAGENT = "subagent"
PIPELINE_SUBAGENT_OPERATOR = "subagent_operator"
# task_builder 是请求级专属管线（任务画布副驾与对话页「任务」档共用）；不属于
# chat_mode，由 state.task_builder 在 prompt 分发处优先裁决。
PIPELINE_TASK_BUILDER = "task_builder"
# 请求体 chat_mode 字段的合法取值(message_builder 归一化用)。
REQUEST_MODES: frozenset[str] = frozenset({MODE_AGENT, MODE_CHAT, MODE_PLAN})

# 只读工具(单一来源):Chat 白名单 / 无人值守 read-only 档 / researcher 只读面
# 三处均从此派生。公网调研工具也列入只读集合以便 researcher 可见，但 Chat 白名单
# 显式排除（见下）。WEB_RESEARCH_TOOL_NAMES 定义见 web_research_constants（契约
# 单一来源）。
#
# 注意:**并发分组不要用这个集合**——见下面的 PARALLEL_SAFE_TOOLS。

READONLY_TOOLS: frozenset[str] = (
    frozenset(
        {
            TEXT_FILE_TOOL,
            "read",
            "grep",
            "calculator",
            "analyze_image",
            "analyze_images",
            VIEW_IMAGE_TOOL_NAME,
            "pdf_read",
            OFFICE_TOOL,
            "office_read",
            MEMORY_TOOL,
            "memory_read",
            "memory_search",
            "memory_get",
            CONVERSATION_TOOL,
            "conversation_search",
            "conversation_get",
            "conversation_status",
        }
    )
    | WEB_RESEARCH_TOOL_NAMES
)

# Chat 白名单 = 本地只读 + ask_user + 待确定表，不含公网调研；knowledge 等混合工具按动作开放（chat_action_scope）。
CHAT_ALLOWED_TOOLS = (READONLY_TOOLS - WEB_RESEARCH_TOOL_NAMES) | {"ask_user"} | CHAT_SCOPED_TOOL_NAMES | QUESTION_TOOLS
# Chat 模式额外放行的 `conversation` 写 action（跨对话通信，不碰工作区）。子代理由工具自身拒绝。
CHAT_PEER_ACTIONS: frozenset[str] = frozenset({"send", "reply"})

# 可并发执行的整工具(`tool_node.partition_tool_calls` 使用方之一)。合并后的
# 领域工具必须再按 action 调用 `tool_protocol.is_parallel_safe_tool_call`，不能
# 因为含只读 action 就把整个工具并行化。它比整工具只读集合多一个
# `subagent_tool`,而**必须**是独立集合:READONLY_TOOLS 同时喂着
# Chat 白名单、无人值守 read-only 档与 researcher 工具面,把 subagent 塞进去等于
# ① Chat 模式能派子代理(子图内部可调写工具 = 隔离逃逸)、② 只读无人值守任务能派
# 子代理、③ researcher 拿到 subagent 工具而递归自我派发——三条都不是并发想要的。
#
# researcher subagent_tool 可并发的依据:每个调用跑在独立子图 + 独立 checkpoint thread_id
# (`subagent-<tool_call_id>`),worker_* 事件按 worker_id 路由,且**浏览器会话也按
# `runtime.context.current_browser_scope` 分到各自的 scope**——最后这一条是硬要求,不是
# 附带说明:researcher 的工具面含全量浏览器(见 `api/agent/deps._get_research_tools`,
# 点击/表单都在内),浏览器会话又按 scope 分进程与 profile,共用一个 scope 时并发调用会
# 互相导航掉对方的标签、`reset_tabs` 还会让别人的 tab_id 集体失效。
# 换句话说:子图隔离的是图状态,挡不住工具侧的共享可写状态,两者都得各自成立。
# 这也是 tool 描述里"同一轮响应里并行调用多个"
# 与 SUBAGENT_MAX_PARALLEL_CALLS 这个名字成立的前提——缺了这一条,每轮 3 个上限就
# 退化成"最多串行 3 个"。
PARALLEL_SAFE_TOOLS: frozenset[str] = (
    READONLY_TOOLS - {TEXT_FILE_TOOL, MEMORY_TOOL, OFFICE_TOOL, CONVERSATION_TOOL}
) | {SUBAGENT_TOOL_NAME}

# Task Builder 专属工具面 TASK_BUILDER_ONLY_TOOLS 的取值在 task_builder.constants（与 OP_* 同源）。
TASK_BUILDER_ALLOWED_TOOLS: frozenset[str] = TASK_BUILDER_ONLY_TOOLS | TASK_BUILDER_SHELL_TOOLS | {"ask_user"}


def _task_builder_tools(multi_task: bool) -> frozenset[str]:
    return TASK_BUILDER_ALLOWED_TOOLS if multi_task else TASK_BUILDER_ALLOWED_TOOLS - TASK_BUILDER_MULTI_TASK_TOOLS


# ---- 请求来源面(surface;与 chat_mode / unattended 正交) ----
# local:桌面端会话;remote:渠道(OA / IM)的 headless 轮次。
#
# surface 只影响提示词(远端场景说明,见 agent.prompts.remote_surface),不得影响工具面:
# 工具表进 prompt cache 的命中前缀,两个面 bind 的工具表一旦不同,面判定抖一下整条缓存就作废。
# 远端操作走宿主 `!` 命令(src-tauri/src/channel/cli.rs),交付物由宿主按 artifact_report 送达。
SURFACE_LOCAL = "local"
SURFACE_REMOTE = "remote"
VALID_SURFACES: frozenset[str] = frozenset({SURFACE_LOCAL, SURFACE_REMOTE})

# tool_node 守门的拒绝文案模板({tool} 为越权工具名)。
CHAT_MODE_BLOCKED_TEMPLATE = (
    "Error: Chat 模式为只读会话，无法执行 {tool}。如需修改文件或执行命令，请切换到 Agent 模式。"
)
TASK_BUILDER_BLOCKED_TEMPLATE = "Error: Task Builder 隔离策略禁止执行工具 {tool}。"

# ---- Harness 入口闸(第四、五道闸)的文本判定 ----
# 已拆到 harness_gate.py(Q-149 乙,只搬不改行为);这里原样转出,旧 import 路径不变。
HARNESS_TRIVIAL_NORMALIZE_RE = _harness_gate.HARNESS_TRIVIAL_NORMALIZE_RE
HARNESS_TRIVIAL_UTTERANCES = _harness_gate.HARNESS_TRIVIAL_UTTERANCES
HARNESS_TRIVIAL_SUFFIX_SLACK = _harness_gate.HARNESS_TRIVIAL_SUFFIX_SLACK
HARNESS_COMPLEX_SIGNAL_MARKERS = _harness_gate.HARNESS_COMPLEX_SIGNAL_MARKERS
HARNESS_LITE_INTENT_MARKERS = _harness_gate.HARNESS_LITE_INTENT_MARKERS
HARNESS_QUESTION_SUFFIXES = _harness_gate.HARNESS_QUESTION_SUFFIXES
is_trivial_request = _harness_gate.is_trivial_request
should_enter_harness = _harness_gate.should_enter_harness


def resolve_mode(value: str | None) -> str:
    """把外部传入的模式值规整为合法取值;非法 / 缺省回落 ``"agent"``(向后兼容)。"""
    return value if value in VALID_MODES else MODE_AGENT


def resolve_harness(
    harness_requested: bool | None,
    mode: str | None,
    *,
    enabled: bool = True,
    user_text: str | None = None,
) -> bool:
    """Harness(Agent Complex 档)生效判定的**单一来源**。

    契约(docs/mode/会话模式与自动化任务边界.md §4):UI 三档
    Chat / Agent Lite / Agent Complex 映射 ``mode × harness`` 双维度。
    四道闸,任一不过即回落 Lite(现行 ReAct):

    1. ``enabled``:进程级保底开关(``config.harness_enabled``,经
       PUT /api/v1/settings/general 下发)——出问题一键回退现行为。
       以参数注入而非 import config,保持本模块零依赖可单测;
    2. chat 模式强制无效:只读会话没有编排可言;
    3. 请求未显式要求(缺省 False)≡ Lite,旧前端零迁移;
    4. 入口复杂度裁决(``user_text`` 非 None 时启用):问候/确认/续行 +
       明显单步问询/复核/解释(见 ``should_enter_harness``)不触发
       harness_start 的完整 LLM 规划,本轮回落 Lite 直答。Complex 是 thread
       sticky 偏好档,本闸保证它不等于"每轮强制进 planner"。调用方对
       "已确认 plan"等明确任务上下文应传 ``None`` 跳过本闸。
    """
    if not enabled:
        return False
    if resolve_mode(mode) == MODE_CHAT:
        return False
    if not harness_requested:
        return False
    if user_text is not None and not should_enter_harness(user_text):
        return False
    return True


def resolve_prompt_pipeline(mode: str | None, harness: bool | None) -> str:
    """``(mode, harness)`` → prompt 管线 id 的**单一来源**(prompts/modes/ 分发用)。

    chat 优先于 harness(纵深防御:即便上游漏调 resolve_harness,只读管线
    也不会被编排管线顶掉);agent + harness → complex,其余 → agent(Lite)。
    """
    resolved = resolve_mode(mode)
    if resolved == MODE_CHAT:
        return PIPELINE_CHAT
    return PIPELINE_COMPLEX if harness else PIPELINE_AGENT


def normalize_surface(value: str | None) -> str:
    """把外部传入的来源面规整为合法取值;非法 / 缺省回落 ``"local"``(最小面)。"""
    return value if value in VALID_SURFACES else SURFACE_LOCAL


def is_remote_surface(value: str | None) -> bool:
    """本轮是否来自远端(渠道)会话。"""
    return normalize_surface(value) == SURFACE_REMOTE


def is_tool_allowed(
    tool_name: str,
    mode: str | None,
    *,
    tool_input: dict | None = None,
    task_builder: bool = False,
    task_builder_multi_task: bool = False,
    plugin_studio_enabled: bool = False,
) -> bool:
    """该工具在当前模式下是否可执行(tool_node 守门用)。"""
    if tool_name == PLUGIN_PACK_TOOL_NAME and not plugin_studio_enabled:
        return False
    if task_builder:
        return tool_name in _task_builder_tools(task_builder_multi_task)
    if tool_name in TASK_BUILDER_ONLY_TOOLS:
        return False
    if tool_name in DEFERRED_META_TOOL_NAMES:
        return True
    if resolve_mode(mode) == MODE_AGENT:
        return True
    if tool_name not in CHAT_ALLOWED_TOOLS:
        return False
    if tool_name == CONVERSATION_TOOL and str((tool_input or {}).get("action") or "") in CHAT_PEER_ACTIONS:
        # 跨对话 send / reply 不碰工作区，收件方按它自己的权限行事；Chat 对话也要能回信。
        return True
    if tool_name in {TEXT_FILE_TOOL, MEMORY_TOOL, OFFICE_TOOL, CONVERSATION_TOOL, *CHAT_SCOPED_TOOL_NAMES}:
        return is_chat_tool_call(tool_name, tool_input)
    return True


def filter_tools_by_mode(
    tools: list[BaseTool],
    mode: str | None,
    *,
    harness: bool = False,
    task_builder: bool = False,
    task_builder_multi_task: bool = False,
    plugin_studio_enabled: bool = False,
) -> list[BaseTool]:
    """按模式过滤可 bind 给模型的工具列表(agent_node bind 前调用)。

    这里**不看 surface**：两个面 bind 同一组工具,所以一条对话内的 tools 指纹不会因为面判定
    而变。曾经有过一组远端专属工具,代价就是那份指纹随面漂移,把 prompt cache 前缀反复打掉。

    延迟调用的两个元工具不在这里放行，只由 `bind_with_deferred` 给周期管线挂上。
    """
    tools = [t for t in tools if t.name not in DEFERRED_META_TOOL_NAMES]
    if not plugin_studio_enabled:
        tools = [t for t in tools if t.name != PLUGIN_PACK_TOOL_NAME]
    if task_builder:
        allowed = _task_builder_tools(task_builder_multi_task)
        return [t for t in tools if t.name in allowed]
    if resolve_mode(mode) == MODE_AGENT:
        return [
            t
            for t in tools
            if t.name not in TASK_BUILDER_ONLY_TOOLS and (t.name != HARNESS_COMPLETE_TOOL_NAME or harness)
        ]
    from app.tools.action_restricted_tool import restrict_tool_actions

    filtered: list[BaseTool] = []
    for tool in tools:
        if tool.name not in CHAT_ALLOWED_TOOLS or tool.name in TASK_BUILDER_ONLY_TOOLS:
            continue
        actions = CHAT_TOOL_ACTIONS.get(tool.name)
        filtered.append(restrict_tool_actions(tool, actions) if actions else tool)
    return filtered


#: 调 vision LLM 槽读图的工具：仅非多模态模型可见。
VISION_LLM_TOOL_NAMES: frozenset[str] = frozenset({"analyze_image", "analyze_images"})
#: 请求把工作区图片作为原生图片块注入下一轮的工具：仅多模态模型可见。
NATIVE_VISION_TOOL_NAMES: frozenset[str] = frozenset({VIEW_IMAGE_TOOL_NAME})


def filter_tools_by_vision(tools: list[BaseTool], *, supports_multimodal: bool) -> list[BaseTool]:
    """按 agent 模型的图片能力裁剪工具面（`filter_tools_by_mode` 之后调用）。

    多模态模型：移除 `analyze_image` / `analyze_images`，保留 `view_image`——从工具
    协议上杜绝它再排队 vision 槽读自己本可直接看到的图；非多模态模型：移除
    `view_image`（注入的原生图片块它看不到），保留两个 vision 工具。
    与 `ModePromptContext.supports_multimodal` 使用同一判定，prompt 与工具面不会漂移。
    """
    drop = VISION_LLM_TOOL_NAMES if supports_multimodal else NATIVE_VISION_TOOL_NAMES
    return [t for t in tools if t.name not in drop]


#: 常驻延迟的低频工具：周期管线里不 bind，经 `tool_search` / `call_deferred_tool` 使用。
LOW_FREQUENCY_DEFERRED_TOOLS: frozenset[str] = frozenset(DEFERRED_TOOL_SUMMARIES)


def deferred_tool_names(tools: list[BaseTool], resident: frozenset[str] = frozenset()) -> list[str]:
    """本轮工具面里应延迟的工具名（已按名字排序）；`resident` 是本对话常驻、不延迟的工具。"""
    return sorted(t.name for t in tools if t.name in LOW_FREQUENCY_DEFERRED_TOOLS and t.name not in resident)


def bind_with_deferred(
    tools: list[BaseTool],
    all_tools: list[BaseTool],
    deferred: list[str],
) -> list[BaseTool]:
    """周期管线的 bind 列表：移除延迟工具，挂上两个元工具（取自完整注册表）。

    没有低频工具也挂：周期内新增的工具只能经它们取定义和调用（方案 §8.2）。
    """
    hidden = set(deferred)
    meta = [t for t in all_tools if t.name in DEFERRED_META_TOOL_NAMES]
    return [t for t in tools if t.name not in hidden] + meta


def chat_mode_blocked_message(tool_name: str) -> str:
    """守门拒绝回执(供 tool_node 构造 ToolMessage)。"""
    return CHAT_MODE_BLOCKED_TEMPLATE.format(tool=tool_name)


def task_builder_blocked_message(tool_name: str) -> str:
    """Task Builder 双向隔离的守门拒绝回执。"""
    return TASK_BUILDER_BLOCKED_TEMPLATE.format(tool=tool_name)
