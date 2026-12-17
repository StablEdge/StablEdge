"""P7-6 Sidecar LLM proxy 拆分包。

`llm/backend_proxy_model.py` 在 P7 之前是 553 行的多职责文件（context、
debug trace、序列化、stream 解析、LangChain 类全混在一处），按 §7.3
拆为：

| 子模块            | 职责                                                          |
|------------------ |-------------------------------------------------------------- |
| `context`         | `current_conversation_id` ContextVar                          |
| `serialization`   | tool_calls 归一化族 + `_messages_to_dicts`                    |
| `request`         | API base 解析 + payload / 请求头组装 + payload 抓取           |
| `stream_events`   | SSE chunk 解析 + tool_call_acc + done 完整性守卫              |
| `stream`          | stream / non-stream transport + non-retryable 守卫            |
| `model`           | `BackendProxyChatModel`（LangChain `BaseChatModel` 实现）     |

兼容门面 `app.llm.backend_proxy_model` 保留 `BackendProxyChatModel` 与
`current_conversation_id` 两个公开符号。
"""
