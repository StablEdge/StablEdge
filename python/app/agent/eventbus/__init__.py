"""事件总线与运行时上下文（阶段2，取代 LangChain callbacks / ``astream_events`` / ``adispatch_custom_event``）。

对齐稿：``.scratch-review/047-no-langgraph/阶段2-对齐稿.md``。

- ``constants`` / ``names``：kind、scope、数据键 / 全部自定义事件名
- ``events``：``BusEvent`` / ``Scope``（``se.bus_event/1``，内嵌执行器的 ``se.run_event/1``）
- ``bus``：``EventBus``（同步 emit、单消费者）
- ``scope``：当前出口、run 栈、``run_scope`` / ``detach_context`` / ``emit``
- ``dispatch``：业务侧发自定义事件
- ``model_events``：模型层、工具层的发射
- ``engine_bridge``：接执行器的 ``event_sink`` / ``tracer``，统一驱动入口
- ``graph_run``：一次图运行的消费口（``BusEvent`` 流 + 最终 state）
- ``run_context``：``RunContext``（``se.run_context/1``）
- ``testing``：仅测试用的 LC 事件转换器

依赖方向单向：``eventbus`` → ``runtime``，``runtime`` 不依赖 ``eventbus``（``detached_context`` 那一行除外，懒调用）。
本包 ``__init__`` 不做任何 import：sidecar 启动路径上按需导入子模块（AGENTS.md 硬性边界 5）。
"""
