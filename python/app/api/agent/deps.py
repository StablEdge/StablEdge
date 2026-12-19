"""Sidecar agent 域共享依赖：engine / graph / base tools 单例。

把 `agent_routes.py` 中的延迟构造逻辑迁出，集中在本模块管理：

- `_get_engine`：`LLMEngine` 单例，绑定 `RustSecurityProxy`。
- `_get_or_compile_graph`：基于 `LLMEngine` + 全量 tool list + skill
  registry 的 LangGraph 编译产物；首次访问时构造并缓存（"compile-once,
  use-many"），skill registry reload 会通过
  `on_registry_reload(_invalidate_graph)` 把缓存清空，下次访问时重新编
  译，保证热更新生效。函数名显式表达"按需 compile + 缓存"语义，避免被
  误解为单纯的 getter。
- `_invalidate_graph`：单例失效钩子。
- `register_reload_hooks()`：把 `_invalidate_graph` 注册到 skill registry
  reload 通道。**显式函数化**（P7-7/PR3/C4）：旧版本依赖 `from . import deps`
  的 import 副作用做注册，aggregator router 不得不写 `# noqa: F401` 注释，
  让人误以为是无用 import；改为显式调用后，意图直白、IDE 不再标
  "unused-import" 警告。聚合 router 在创建时调用一次即可。

`GRAPH_RECURSION_LIMIT` 与 build 函数的常量一并挪到这里，避免 route 模
块之间互相 import 形成循环。
"""

from __future__ import annotations

from app.agent import team_hooks
from app.agent.graph import build_agent_graph
from app.agent.services.chat_action_scope import CHAT_ACTION_SCOPED_TOOLS
from app.agent.services.mode_policy import MODE_AGENT, READONLY_TOOLS, filter_tools_by_mode
from app.agent.services.tool_protocol import READONLY_ACTIONS
from app.agent.subagents import create_default_registry
from app.agent.team.task_tool import create_team_tools
from app.config import config
from app.flavor import is_me_build
from app.llm.engine import LLMEngine
from app.plugins.availability import plugins_open
from app.security_proxy import RustSecurityProxy
from app.skills.registry import get_shared_registry, on_registry_reload
from app.tools.action_restricted_tool import restrict_tool_actions
from app.tools.artifact_tool import ALL_ARTIFACT_TOOLS
from app.tools.ask_user_tool import ALL_ASK_USER_TOOLS
from app.tools.browser_tool import ALL_BROWSER_TOOLS
from app.tools.calculator import ALL_CALCULATOR_TOOLS
from app.tools.cicd_tool import ALL_CICD_TOOLS
from app.tools.cli_install import ALL_CLI_INSTALL_TOOLS
from app.tools.conversation_tools import ALL_CONVERSATION_TOOLS
from app.tools.creative_image import ALL_CREATIVE_IMAGE_TOOLS
from app.tools.deferred_tools import make_deferred_meta_tools
from app.tools.delegate import create_subagent_tool
from app.tools.file_ops import ALL_FILE_TOOLS
from app.tools.harness_tool import ALL_HARNESS_TOOLS
from app.tools.image_analysis import ALL_IMAGE_TOOLS
from app.tools.issue_tool import ALL_ISSUE_TOOLS
from app.tools.knowledge_tool import ALL_KNOWLEDGE_TOOLS
from app.tools.mcp_install import ALL_MCP_INSTALL_TOOLS
from app.tools.memory_tools import ALL_MEMORY_TOOLS
from app.tools.office_tool import ALL_OFFICE_TOOLS, sync_office_xlsx_capabilities
from app.tools.pdf_tool import ALL_PDF_TOOLS
from app.tools.plugin_pack import ALL_PLUGIN_PACK_TOOLS
from app.tools.plugin_worker_tool import ALL_PLUGIN_WORKER_TOOLS
from app.tools.plugin_workspace_tool import ALL_PLUGIN_WORKSPACE_TOOLS
from app.tools.question_constants import QUESTION_TOOL_NAMES
from app.tools.question_tools import ALL_QUESTION_TOOLS
from app.tools.report_tool import ALL_REPORT_TOOLS
from app.tools.rule_proposal_tool import ALL_RULE_PROPOSAL_TOOLS
from app.tools.schedule_tool import registered_schedule_tools
from app.tools.screenshot_tool import ALL_SCREENSHOT_TOOLS
from app.tools.secret_env_tool import ALL_SECRET_ENV_TOOLS
from app.tools.shell_tool import ALL_SHELL_TOOLS
from app.tools.skill_install import ALL_SKILL_INSTALL_TOOLS
from app.tools.skill_tool import create_skill_tool
from app.tools.sleep_tool import ALL_SLEEP_TOOLS
from app.tools.task_graph_tools import ALL_TASK_GRAPH_TOOLS
from app.tools.theme_tools import ALL_THEME_TOOLS
from app.tools.todo_tool import ALL_TODO_TOOLS, TODO_TOOL_NAME
from app.tools.transcribe_media_tool import ALL_TRANSCRIBE_MEDIA_TOOLS
from app.tools.view_image_tool import ALL_VIEW_IMAGE_TOOLS
from app.tools.web_research_tool import ALL_WEB_RESEARCH_TOOLS

GRAPH_RECURSION_LIMIT = 4096

_engine: LLMEngine | None = None
_compiled_graph = None
_registered_tools: list = []


def _get_engine() -> LLMEngine:
    global _engine
    if _engine is None:
        proxy = RustSecurityProxy(config.rust_security_url)
        _engine = LLMEngine(proxy)
    return _engine


def _invalidate_graph() -> None:
    global _compiled_graph
    _compiled_graph = None


_reload_hooks_registered = False


def register_reload_hooks() -> None:
    """把 `_invalidate_graph` 显式注册到 skill registry reload 通道。

    幂等：重复调用只注册一次（pytest collect 多次 import / aggregator 多次
    构造场景都会经过这里，不能让回调列表无限增长）。
    """
    global _reload_hooks_registered
    if _reload_hooks_registered:
        return
    on_registry_reload(_invalidate_graph)
    _reload_hooks_registered = True


def _media_tools() -> list:
    """生图与音视频转写。Me 0.4.6 不带（用户定，0.4.7 的 me/media-046 接上本地模型后再开），
    否则模型会把它们当能力讲出来，调用又因为没有 DAB 而失败。"""
    if is_me_build():
        return []
    return [*ALL_CREATIVE_IMAGE_TOOLS, *ALL_TRANSCRIBE_MEDIA_TOOLS]


def _plugin_tools() -> list:
    """插件的三个工具；这台机器不开放插件时一个都不注册（开不开放由宿主告知，见 `app.plugins.availability`）。"""
    if not plugins_open():
        return []
    return ALL_PLUGIN_WORKSPACE_TOOLS + ALL_PLUGIN_WORKER_TOOLS + ALL_PLUGIN_PACK_TOOLS


def _get_base_tools():
    """Tools available to all agents including sub-agents (no delegate)."""
    return (
        ALL_FILE_TOOLS
        + ALL_CALCULATOR_TOOLS
        + ALL_IMAGE_TOOLS
        + _media_tools()
        # view_image 与 analyze_image(s) 互斥：bind 前由 filter_tools_by_vision 按
        # agent 模型的 supports_multimodal 只保留其中一侧。
        + ALL_VIEW_IMAGE_TOOLS
        + ALL_PDF_TOOLS
        + ALL_OFFICE_TOOLS
        + ALL_SHELL_TOOLS
        + ALL_SECRET_ENV_TOOLS
        + ALL_CICD_TOOLS
        + ALL_SLEEP_TOOLS
        + ALL_SCREENSHOT_TOOLS
        + ALL_BROWSER_TOOLS
        + ALL_WEB_RESEARCH_TOOLS
        + ALL_TODO_TOOLS
        + ALL_HARNESS_TOOLS
        + ALL_ASK_USER_TOOLS
        # 只在本轮 question_scope.eligible 的主 Agent 工具面里出现（`question_scope.filter_question_tools`）。
        + ALL_QUESTION_TOOLS
        + ALL_MEMORY_TOOLS
        + ALL_KNOWLEDGE_TOOLS
        + ALL_CONVERSATION_TOOLS
        + ALL_ARTIFACT_TOOLS
        + _plugin_tools()
        + ALL_THEME_TOOLS
        + ALL_TASK_GRAPH_TOOLS
        + ALL_SKILL_INSTALL_TOOLS
        + ALL_MCP_INSTALL_TOOLS
        + ALL_CLI_INSTALL_TOOLS
        + ALL_RULE_PROPOSAL_TOOLS
        + ALL_ISSUE_TOOLS
        + team_hooks.share_tools()
    )


def unattended_tool_surface() -> dict[str, str]:
    """无人值守 agent 节点上模型能看到的工具：名字 → 描述。

    给白名单选择器用（``GET /api/v1/tools/unattended-allowlist``）。从 `_get_base_tools`
    过同一个 `filter_tools_by_mode`，所以清单和真正 bind 的那份不会分叉。

    两处刻意的取舍：

    - `plugin_studio_enabled=False`：插件工作台开关是**每请求**从宿主带下来的，
      这个 GET 无从得知。按关处理 → `plugin_pack` 不进清单，清单里只有"任何时候
      都存在"的工具。
    - 不含 `subagent_tool`：造它要先造 engine 与子代理注册表，为了一句描述把这
      条链拉起来不值当。清单外的名字仍可手填（选择器留了自定义入口）。
    """
    # 待确定表工具按轮注册，不算"任何时候都存在"的工具。
    base = [t for t in _get_base_tools() if t.name not in QUESTION_TOOL_NAMES]
    tools = base + [create_skill_tool(get_shared_registry())]
    return {t.name: (t.description or "") for t in filter_tools_by_mode(tools, MODE_AGENT)}


def _get_research_tools(base_tools) -> list:
    """研究子代理的受限工具面：只读检索 + 全量浏览器 + report_result。

    只读清单从 `mode_policy.READONLY_TOOLS` 派生（单一来源，禁止平行清单）；
    浏览器工具全量保留（含点击/表单，仍经既有 Security Gateway 审批通道）；
    `report_result` 向主 agent 汇报、不落盘；researcher 在注册表里另加 `write_report`
    （只写对话目录里自己的报告），quick 直接用本列表。subagent/skill
    刻意排除——子代理再派生属隔离逃逸。
    """
    readonly = [
        restrict_tool_actions(t, READONLY_ACTIONS[t.name]) if t.name in READONLY_ACTIONS else t
        for t in base_tools
        if t.name in READONLY_TOOLS
    ]
    browser = [t for t in base_tools if t.name == "browser"]
    return readonly + _action_scoped_tools(base_tools) + browser + _subagent_todo_tools(base_tools) + ALL_REPORT_TOOLS


def _action_scoped_tools(base_tools) -> list:
    """按动作开放的读写混合工具（knowledge 只给云盘只读动作），白名单见 ``chat_action_scope``。"""
    return [
        restrict_tool_actions(t, CHAT_ACTION_SCOPED_TOOLS[t.name])
        for t in base_tools
        if t.name in CHAT_ACTION_SCOPED_TOOLS
    ]


def _subagent_todo_tools(base_tools) -> list:
    """子代理自己的进度清单：子树发出的 ``todo_update`` 由流层改成 ``worker_todo_update``，不写父对话进度。"""
    return [t for t in base_tools if t.name == TODO_TOOL_NAME]


def _get_operator_tools(base_tools) -> list:
    """操作子代理工具面：只读 + 三个显式操作工具 + report_result。

    不包含 subagent_tool / skill / plugin，也不包含 shell_wait 等扩展执行面。
    """
    selected = []
    for tool in base_tools:
        if tool.name == "text_file":
            selected.append(tool)
        elif tool.name == "terminal":
            selected.append(restrict_tool_actions(tool, frozenset({"execute"})))
        elif tool.name in READONLY_TOOLS:
            actions = READONLY_ACTIONS.get(tool.name)
            selected.append(restrict_tool_actions(tool, actions) if actions else tool)
    return selected + _action_scoped_tools(base_tools) + _subagent_todo_tools(base_tools) + ALL_REPORT_TOOLS


def _get_or_compile_graph():
    """Return the cached LangGraph; compile-then-cache on first call.

    "compile-once, use-many"：第一次访问时把全部 tools + skill registry
    丢给 `build_agent_graph` 编译，之后命中缓存直接返回；skill registry
    reload 通过 `_invalidate_graph` 清缓存，下次访问会重新编译。
    """
    global _compiled_graph, _registered_tools
    if _compiled_graph is None:
        engine = _get_engine()
        base_tools = _get_base_tools()
        skill_registry = get_shared_registry()
        subagent_registry = create_default_registry(
            _get_research_tools(base_tools),
            _get_operator_tools(base_tools),
        )
        subagent_tool = create_subagent_tool(engine, subagent_registry, base_tools, skill_registry)
        skill_tool = create_skill_tool(skill_registry)
        # 只在办公室对话里可见（`team.policy.filter_team_tools`），普通对话的工具面不变。
        team_tools = create_team_tools(engine, base_tools + [skill_tool], skill_registry)
        # 对话定时只给主 Agent（子代理不记定时），受 `SCHEDULE_TOOLS_ENABLED` 开关控制。
        all_tools = base_tools + [subagent_tool, skill_tool, *team_tools, *registered_schedule_tools()]
        all_tools += make_deferred_meta_tools(all_tools)
        _compiled_graph = build_agent_graph(engine, all_tools, skill_registry=skill_registry)
        _registered_tools = all_tools
    return _compiled_graph


def _get_or_compile_graph_synced():
    """先按能力位缓存同步工具说明（目前只有 office 的 xlsx 段，附录 A.8），说明变了就重编译图。

    不等探测：没问到时后台问，问到的结果下一轮生效。子代理工具是编译时包出来的副本，所以说明变了必须整图重编。
    """
    if sync_office_xlsx_capabilities():
        _invalidate_graph()
    return _get_or_compile_graph()


def registered_tools() -> list:
    """主图注册的全部工具，与编译进图的同一份。"""
    _get_or_compile_graph()
    return list(_registered_tools)
