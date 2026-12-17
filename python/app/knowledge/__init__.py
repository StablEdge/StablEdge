"""云端文本知识库的纯 Python 逻辑层（HTTP 客户端、结构约定、读写编排）。

本包不得 import ``langchain*`` / ``langgraph*``（`check:structure` 的 knowledge-framework-import 规则）；
工具注册在 ``app.tools.knowledge_tool``。设计见 ``docs/云端文本知识库接入方案.md`` 第四节。
"""
