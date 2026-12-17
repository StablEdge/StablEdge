"""`mode_policy` 模式策略判定的单元测试(成功 / 失败 / 边界三路径)。"""

from __future__ import annotations

import inspect

from app.agent.services.mode_policy import (
    CHAT_ALLOWED_TOOLS,
    MODE_AGENT,
    MODE_CHAT,
    PARALLEL_SAFE_TOOLS,
    PIPELINE_AGENT,
    PIPELINE_CHAT,
    PIPELINE_COMPLEX,
    READONLY_TOOLS,
    SURFACE_LOCAL,
    SURFACE_REMOTE,
    TASK_BUILDER_ALLOWED_TOOLS,
    TASK_BUILDER_ONLY_TOOLS,
    chat_mode_blocked_message,
    filter_tools_by_mode,
    filter_tools_by_vision,
    is_remote_surface,
    is_tool_allowed,
    is_trivial_request,
    normalize_surface,
    resolve_harness,
    resolve_mode,
    resolve_prompt_pipeline,
    should_enter_harness,
    task_builder_blocked_message,
)
from app.primitives.tools import StructuredTool
from app.task_builder.constants import is_multi_task_builder
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME


def _tool(name: str) -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_noop, name=name, description="fake")


def test_resolve_mode_falls_back_to_agent():
    assert resolve_mode(MODE_CHAT) == MODE_CHAT
    assert resolve_mode(MODE_AGENT) == MODE_AGENT
    # 缺省 / 非法值回落 agent(跨进程版本兼容:旧前端缺字段行为不变)。
    assert resolve_mode(None) == MODE_AGENT
    assert resolve_mode("") == MODE_AGENT
    assert resolve_mode("nonsense") == MODE_AGENT


def test_chat_whitelist_excludes_web_research_but_keeps_local_readonly():
    # 公网调研只读工具在 READONLY_TOOLS 中（供 researcher），但不进 Chat。
    assert "fetch_page" in READONLY_TOOLS
    assert "web_search" in READONLY_TOOLS
    assert "fetch_page" not in CHAT_ALLOWED_TOOLS
    assert "web_search" not in CHAT_ALLOWED_TOOLS
    # 本地只读仍是 Chat 子集。
    local_readonly = READONLY_TOOLS - {"fetch_page", "web_search"}
    assert local_readonly <= CHAT_ALLOWED_TOOLS
    assert "ask_user" in CHAT_ALLOWED_TOOLS
    # 关键排除项:写工具 / 执行类 / 子图逃逸路径绝不在白名单内。
    for name in (
        "file_create",
        "file_modify",
        "shell_execute",
        SUBAGENT_TOOL_NAME,
        "skill",
        "todo_write",
        "memory_append",
    ):
        assert name not in CHAT_ALLOWED_TOOLS, name


def test_parallel_set_adds_subagent_without_widening_permission_sets():
    """并发口径与权限口径必须只差 `subagent` 这一项，且只往调度侧加。

    把 subagent 直接塞进 READONLY_TOOLS 是最省事也最危险的"修法"：那会顺带让
    Chat 模式与无人值守 read-only 档都能派子代理（子图内部可调写工具），并让
    researcher 拿到 subagent 工具而递归自我派发。
    """
    assert SUBAGENT_TOOL_NAME in PARALLEL_SAFE_TOOLS
    assert SUBAGENT_TOOL_NAME not in READONLY_TOOLS
    assert SUBAGENT_TOOL_NAME not in CHAT_ALLOWED_TOOLS
    assert PARALLEL_SAFE_TOOLS - READONLY_TOOLS == {SUBAGENT_TOOL_NAME}
    # 合并后的混合读写工具必须按 action 判定，不能把整个顶层工具标成可并发。
    assert READONLY_TOOLS - PARALLEL_SAFE_TOOLS == {
        "text_file",
        "memory",
        "conversation",
        "office",
    }


def test_chat_blocks_web_research_tools():
    assert is_tool_allowed("fetch_page", MODE_CHAT) is False
    assert is_tool_allowed("web_search", MODE_CHAT) is False
    assert is_tool_allowed("fetch_page", MODE_AGENT) is True
    assert is_tool_allowed("web_search", MODE_AGENT) is True


def test_is_tool_allowed_gates_only_chat_mode():
    # agent 模式(含缺省/非法回落)一律放行。
    assert is_tool_allowed("file_create", MODE_AGENT) is True
    assert is_tool_allowed("file_create", None) is True
    assert is_tool_allowed("file_create", "bogus") is True
    # chat 模式只放白名单。
    assert is_tool_allowed("read", MODE_CHAT) is True
    assert is_tool_allowed("grep", MODE_CHAT) is True
    assert is_tool_allowed("ask_user", MODE_CHAT) is True
    assert is_tool_allowed("memory_read", MODE_CHAT) is True
    assert is_tool_allowed("file_create", MODE_CHAT) is False
    assert is_tool_allowed("shell_execute", MODE_CHAT) is False
    assert is_tool_allowed("memory_append", MODE_CHAT) is False
    # 未知新工具默认拒绝(allowlist 语义)。
    assert is_tool_allowed("future_new_tool", MODE_CHAT) is False


def test_remote_surface_normalization_defaults_to_local():
    assert normalize_surface(SURFACE_REMOTE) == SURFACE_REMOTE
    assert normalize_surface(SURFACE_LOCAL) == SURFACE_LOCAL
    # 缺省 / 非法值回落最小面：跨版本请求缺字段时不该被当成远端会话，那会让桌面对话拿到
    # 一段"对面看不到你的磁盘"的说明。
    for value in (None, "", "REMOTE", "nonsense"):
        assert normalize_surface(value) == SURFACE_LOCAL
    assert is_remote_surface(SURFACE_REMOTE) is True
    assert is_remote_surface(None) is False


def test_the_tool_surface_no_longer_depends_on_where_the_request_came_from():
    # 两端 bind 同一组工具是硬要求：工具表进 prompt cache 的命中前缀，让它随面变化等于同一条
    # 对话反复冷启动。远端的会话管理已改由用户敲 `!` 命令由宿主直接执行，工具面里不该再有它们
    # 的痕迹——留一条也会让模型去调一个不存在的工具，白烧一轮。
    for gone in ("remote_conversation", "remote_model", "remote_send_file", "remote_plugin"):
        assert gone not in READONLY_TOOLS, gone
        assert gone not in CHAT_ALLOWED_TOOLS, gone
        assert gone not in TASK_BUILDER_ALLOWED_TOOLS, gone
        # Chat 是 allowlist 语义，名单外一律拒——曾经这几个名字在这里是特例放行的。
        assert is_tool_allowed(gone, MODE_CHAT) is False, gone
    # 判定入口不再接受 surface：还认这个参数就意味着某处仍按面做加减法。
    assert "surface" not in inspect.signature(filter_tools_by_mode).parameters
    assert "surface" not in inspect.signature(is_tool_allowed).parameters


def test_plugin_pack_requires_host_authoritative_studio_mode():
    tools = [_tool("read"), _tool("plugin_pack"), _tool("plugin_workspace")]
    disabled = filter_tools_by_mode(tools, MODE_AGENT, plugin_studio_enabled=False)
    assert [tool.name for tool in disabled] == ["read", "plugin_workspace"]
    enabled = filter_tools_by_mode(tools, MODE_AGENT, plugin_studio_enabled=True)
    assert [tool.name for tool in enabled] == ["read", "plugin_pack", "plugin_workspace"]
    assert not is_tool_allowed("plugin_pack", MODE_AGENT, plugin_studio_enabled=False)
    assert is_tool_allowed("plugin_pack", MODE_AGENT, plugin_studio_enabled=True)


def test_filter_tools_by_mode():
    tools = [
        _tool("read"),
        _tool("grep"),
        _tool("memory_read"),
        _tool("memory_append"),
        _tool("file_create"),
        _tool("ask_user"),
        _tool(SUBAGENT_TOOL_NAME),
        _tool("shell_execute"),
        _tool("shell_wait"),
        _tool("graph_snapshot"),
        _tool("graph_add_node"),
    ]
    # 普通 agent 反向看不到 builder 专属工具。
    agent_names = [t.name for t in filter_tools_by_mode(tools, MODE_AGENT)]
    assert agent_names == [
        "read",
        "grep",
        "memory_read",
        "memory_append",
        "file_create",
        "ask_user",
        SUBAGENT_TOOL_NAME,
        "shell_execute",
        "shell_wait",
    ]
    assert [t.name for t in filter_tools_by_mode(tools, None)] == agent_names
    # chat 模式只剩白名单工具。
    filtered = filter_tools_by_mode(tools, MODE_CHAT)
    assert [t.name for t in filtered] == ["read", "grep", "memory_read", "ask_user"]
    # builder 只剩图工具、受控 shell 与 ask_user，普通文件/子代理工具不可见。
    builder = filter_tools_by_mode(tools, MODE_AGENT, task_builder=True)
    assert [t.name for t in builder] == [
        "ask_user",
        "shell_execute",
        "shell_wait",
        "graph_snapshot",
        "graph_add_node",
    ]


def test_harness_tool_surface_separates_planner_and_executor_progress():
    tools = [_tool("read"), _tool("todo_write"), _tool("complete_current_todo")]
    assert [t.name for t in filter_tools_by_mode(tools, MODE_AGENT)] == [
        "read",
        "todo_write",
    ]
    assert [t.name for t in filter_tools_by_mode(tools, MODE_AGENT, harness=True)] == [
        "read",
        "todo_write",
        "complete_current_todo",
    ]


def test_task_builder_tool_isolation_is_bidirectional():
    assert TASK_BUILDER_ONLY_TOOLS < TASK_BUILDER_ALLOWED_TOOLS
    assert is_tool_allowed("graph_snapshot", MODE_AGENT, task_builder=True)
    assert is_tool_allowed("ask_user", MODE_AGENT, task_builder=True)
    assert is_tool_allowed("shell_execute", MODE_AGENT, task_builder=True)
    assert is_tool_allowed("shell_kill", MODE_AGENT, task_builder=True)
    assert not is_tool_allowed("read", MODE_AGENT, task_builder=True)
    assert not is_tool_allowed("file_create", MODE_AGENT, task_builder=True)
    assert not is_tool_allowed("graph_snapshot", MODE_AGENT)
    assert not is_tool_allowed("graph_run_task", MODE_CHAT)


def test_multi_task_tools_only_for_chat_surface_builder():
    tools = [_tool("graph_snapshot"), _tool("task_list"), _tool("task_new"), _tool("task_open")]
    canvas = filter_tools_by_mode(tools, MODE_AGENT, task_builder=True)
    assert [t.name for t in canvas] == ["graph_snapshot"]
    chat = filter_tools_by_mode(tools, MODE_AGENT, task_builder=True, task_builder_multi_task=True)
    assert [t.name for t in chat] == ["graph_snapshot", "task_list", "task_new", "task_open"]
    assert not is_tool_allowed("task_open", MODE_AGENT, task_builder=True)
    assert is_tool_allowed("task_open", MODE_AGENT, task_builder=True, task_builder_multi_task=True)
    assert not is_tool_allowed("task_new", MODE_AGENT)
    assert is_multi_task_builder({"multi_task": True})
    assert not is_multi_task_builder(None)


def test_task_builder_blocked_message_mentions_tool():
    msg = task_builder_blocked_message("shell_execute")
    assert "shell_execute" in msg
    assert "Task Builder" in msg


def test_blocked_message_mentions_tool_and_mode_switch():
    msg = chat_mode_blocked_message("file_create")
    assert "file_create" in msg
    assert "Agent" in msg


def test_resolve_harness_defaults_to_lite():
    # 缺省 / 显式 False ≡ Agent Lite(现行 ReAct),旧前端零迁移。
    assert resolve_harness(None, MODE_AGENT) is False
    assert resolve_harness(False, MODE_AGENT) is False
    assert resolve_harness(None, None) is False


def test_resolve_harness_requires_agent_mode():
    # 请求 harness 且 agent 模式(含缺省/非法回落)→ Complex 生效。
    assert resolve_harness(True, MODE_AGENT) is True
    assert resolve_harness(True, None) is True
    assert resolve_harness(True, "bogus") is True
    # chat 模式强制无效(契约 §4:只读会话没有编排可言)。
    assert resolve_harness(True, MODE_CHAT) is False


def test_resolve_harness_kill_switch_forces_lite():
    # 进程级保底开关 off → 无条件回落 Lite,一键回退现行为。
    assert resolve_harness(True, MODE_AGENT, enabled=False) is False
    assert resolve_harness(False, MODE_AGENT, enabled=False) is False


def test_is_trivial_request_greetings_and_acks():
    # 问候 / 致谢 / 确认:不值得整套编排。
    for text in ("你好", "您好！", "  hi  ", "Hello!", "在吗?", "谢谢", "好的", "嗯嗯", "OK", "收到~", "辛苦了"):
        assert is_trivial_request(text) is True, text


def test_is_trivial_request_continuation_commands():
    # 续行指令:已有任务上下文,重新规划纯属浪费。
    for text in ("继续", "继续吧", "接着来", "continue", "go on", "下一步", "然后呢?"):
        assert is_trivial_request(text) is True, text


def test_is_trivial_request_empty_and_punctuation_only():
    assert is_trivial_request("") is True
    assert is_trivial_request(None) is True
    assert is_trivial_request("？！。") is True


def test_is_trivial_request_real_tasks_not_trivial():
    # 真任务(含问候/续行前缀但带实质内容):必须照常编排。
    for text in (
        "你好，帮我重构整个项目",
        "继续优化整个模块的性能",
        "修复登录bug",
        "帮我写一个爬虫脚本",
        "分析这份报表并生成总结文档",
    ):
        assert is_trivial_request(text) is False, text


def test_resolve_harness_trivial_input_falls_back_to_lite():
    # 第四道闸:琐碎输入回落 Lite,不触发 harness_start 完整规划。
    assert resolve_harness(True, MODE_AGENT, user_text="你好") is False
    assert resolve_harness(True, MODE_AGENT, user_text="继续") is False
    # 真任务照常生效。
    assert resolve_harness(True, MODE_AGENT, user_text="重构登录模块并补测试") is True
    # user_text=None ≡ 跳过该闸(已确认 plan 等明确任务上下文)。
    assert resolve_harness(True, MODE_AGENT, user_text=None) is True


def test_should_enter_harness_single_step_questions_fall_back():
    # 入口裁决:明显单步问询/复核/解释 → 本轮 Lite(不进昂贵 planner)。
    for text in (
        "为什么会出现三次重试？",
        "这两个函数有什么区别",
        "解释一下这段代码",
        "帮我复核刚才的改动",
        "这个报错是什么意思",
        "刚才的方案靠谱吗",
        "怎么查看日志呢",
    ):
        assert should_enter_harness(text) is False, text


def test_should_enter_harness_complex_signals_enter():
    # 出现编排信号(多步/工程改动/批量)→ 进入 harness。
    for text in (
        "重构整个登录模块",
        "把数据层迁移到新接口",
        "批量重命名这些文件",
        "实现一个导出功能并补测试",
        "先改 A 然后改 B 最后跑测试",
    ):
        assert should_enter_harness(text) is True, text


def test_should_enter_harness_complex_signal_overrides_question_form():
    # 疑问句式但带编排信号:仍按编排处理(宁可多编排,不可漏编排真任务)。
    assert should_enter_harness("能帮我重构整个模块吗？") is True


def test_should_enter_harness_default_declarative_enters():
    # 无明确信号的陈述式输入:默认进入 harness,保持原"宁可多编排"口径。
    assert should_enter_harness("把这三个文件的编码统一成 utf-8") is True
    assert should_enter_harness("给项目加一个配置加载层") is True


def test_should_enter_harness_trivial_and_empty_fall_back():
    # trivial(问候/续行)与空输入是它的真子集 → False。
    assert should_enter_harness("你好") is False
    assert should_enter_harness("继续") is False
    assert should_enter_harness("") is False
    assert should_enter_harness(None) is False


def test_resolve_harness_second_turn_question_falls_back_to_lite():
    # 复现修复:Complex sticky 第二轮"再问个问题"不再无脑进 planner。
    assert resolve_harness(True, MODE_AGENT, user_text="为什么会出现三次重试？") is False
    assert resolve_harness(True, MODE_AGENT, user_text="解释一下这个错误") is False
    # 真编排任务仍进 Complex。
    assert resolve_harness(True, MODE_AGENT, user_text="重构整个支付流程") is True


def test_resolve_prompt_pipeline():
    # (mode, harness) → 管线 id 的单点裁决。
    assert resolve_prompt_pipeline(MODE_AGENT, False) == PIPELINE_AGENT
    assert resolve_prompt_pipeline(MODE_AGENT, True) == PIPELINE_COMPLEX
    assert resolve_prompt_pipeline(MODE_CHAT, False) == PIPELINE_CHAT
    # chat 优先于 harness(纵深防御:只读管线不被编排管线顶掉)。
    assert resolve_prompt_pipeline(MODE_CHAT, True) == PIPELINE_CHAT
    # 缺省/非法 mode 回落 agent 谱系。
    assert resolve_prompt_pipeline(None, False) == PIPELINE_AGENT
    assert resolve_prompt_pipeline(None, True) == PIPELINE_COMPLEX
    assert resolve_prompt_pipeline("bogus", None) == PIPELINE_AGENT


def test_filter_tools_by_vision_swaps_image_tool_surface():
    """多模态模型看不到 analyze_image(s)，非多模态模型看不到 view_image；其它工具不动。"""
    tools = [_tool("read"), _tool("analyze_image"), _tool("analyze_images"), _tool("view_image"), _tool("browser")]

    multimodal = [t.name for t in filter_tools_by_vision(tools, supports_multimodal=True)]
    assert multimodal == ["read", "view_image", "browser"]

    text_only = [t.name for t in filter_tools_by_vision(tools, supports_multimodal=False)]
    assert text_only == ["read", "analyze_image", "analyze_images", "browser"]


def test_view_image_is_readonly_and_chat_visible():
    # view_image 只请求注入原生图片块，不写盘、不调 vision LLM：属于只读面，Chat 模式可见。
    assert "view_image" in READONLY_TOOLS
    assert "view_image" in CHAT_ALLOWED_TOOLS
