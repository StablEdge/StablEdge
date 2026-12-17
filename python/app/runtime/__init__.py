"""Sidecar request-scoped runtime context.

`runtime.context.current_thread_id` 取代旧的 `app.config.config.current_thread_id`
全局可变属性。改用 `contextvars.ContextVar` 后，多并发请求互不污染：
每个 `/message` / `/stream` 进入时由路由层 `current_thread_id.set(req.thread_id)`，
工具消费点（`tools/*.py`）以 `current_thread_id.get()` 读取。

`current_conversation_id` 仍保留在 `app.llm.proxy.context`：它服务 backend
LLM proxy 的 `conversation_id` payload，与本模块的 thread 上下文是两个独立维度
（thread = 桌面会话，conversation = backend 对话归属）。
"""
