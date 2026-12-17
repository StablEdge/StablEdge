from stabledge_mh.domain.enums.provider_enum import ProviderEnum

_MESSAGES_MCP_MODELS = frozenset(
    {
        (ProviderEnum.ANTHROPIC, "claude-opus-4-7"),
        (ProviderEnum.MINIMAX, "MiniMax-M3"),
        (ProviderEnum.MINIMAX, "MiniMax-M2.7"),
        (ProviderEnum.MINIMAX, "MiniMax-M3.1-Flash"),
        (ProviderEnum.QWEN, "qwen3.6-plus"),
        (ProviderEnum.QWEN, "qwen3.7-max"),
        (ProviderEnum.QWEN, "qwen3.7-plus"),
    }
)


def supports_messages_mcp(provider: ProviderEnum, provider_model: str) -> bool:
    """Return whether a native Messages model is approved for platform MCP."""
    return (provider, provider_model) in _MESSAGES_MCP_MODELS
