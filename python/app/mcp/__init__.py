"""本地 MCP 接入的 sidecar 侧：安全网关 ``/secure/mcp/*`` 客户端与结果整理。

纯 Python，禁止 import ``langchain*`` / ``langgraph*``（结构测试 ``test_mcp_structure`` 拦截）；
接进延迟工具目录、审批与事件的唯一转接点是 ``app.agent.services.mcp_adapter``。
"""
