"""Resolve explicitly registered MCP servers without accepting caller URLs."""
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.mcp import McpServerConfig

LOCAL_TEST_SERVER_ID = "local-test"


class McpServerRegistry:
    def __init__(self, *, local_test_url: str, tool_timeout_seconds: int) -> None:
        self._local_test_url = local_test_url.strip()
        self._tool_timeout_seconds = tool_timeout_seconds

    def resolve(self, server_id: str) -> McpServerConfig:
        if server_id != LOCAL_TEST_SERVER_ID or not self._local_test_url:
            raise ProviderException(
                message=f"MCP server is not configured: {server_id}",
                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
            )
        return McpServerConfig(
            server_id=LOCAL_TEST_SERVER_ID,
            url=self._local_test_url,
            tool_timeout_seconds=self._tool_timeout_seconds,
        )
