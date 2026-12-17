"""自研图执行器（替换 LangGraph；对齐稿 ``.scratch-review/047-no-langgraph/对齐稿.md``）。

分层：``spec``（GraphSpec，纯数据）→ ``engine``（与框架无关的主循环）→ ``compiled.AgentGraph``；
事件、config 注入由 ``app.agent.eventbus`` 接（单向依赖 eventbus → runtime）。

本包 ``__init__`` 不做任何 import：sidecar 启动路径上按需导入子模块（AGENTS.md 硬性边界 5）。
"""
