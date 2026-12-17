"""Provider adapter graph used by the text gateway composition root."""

from stabledge_mh.providers.llm.adapter_extension import composition_overrides
from stabledge_mh.providers.llm.anthropic.chat_completions_adapter import (
    AnthropicChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.anthropic.client_factory import AnthropicClientFactory
from stabledge_mh.providers.llm.anthropic.files_adapter import AnthropicFilesAdapter
from stabledge_mh.providers.llm.anthropic.messages_adapter import AnthropicMessagesAdapter
from stabledge_mh.providers.llm.anthropic.response_assembler import AnthropicResponseAssembler
from stabledge_mh.providers.llm.deepseek.chat_completions_adapter import (
    DeepSeekChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.deepseek.client_factory import DeepSeekClientFactory
from stabledge_mh.providers.llm.deepseek.llm_adapter import DeepSeekLlmAdapter
from stabledge_mh.providers.llm.moonshot.chat_completions_adapter import (
    MoonshotChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.moonshot.client_factory import MoonshotClientFactory
from stabledge_mh.providers.llm.moonshot.llm_adapter import MoonshotLlmAdapter
from stabledge_mh.providers.llm.openai.chat_completions_adapter import (
    OpenAIChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.openai.client_factory import OpenAIClientFactory
from stabledge_mh.providers.llm.openai.files_adapter import OpenAIFilesAdapter
from stabledge_mh.providers.llm.openai.responses_adapter import OpenAIResponsesAdapter
from stabledge_mh.providers.llm.qwen.chat_completions_adapter import (
    QwenChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.qwen.client_factory import QwenClientFactory
from stabledge_mh.providers.llm.qwen.llm_adapter import QwenLlmAdapter
from stabledge_mh.providers.llm.zai.chat_completions_adapter import ZAIChatCompletionsAdapter
from stabledge_mh.providers.llm.zai.client_factory import ZAIClientFactory
from stabledge_mh.providers.llm.zai.llm_adapter import ZaiLlmAdapter
from stabledge_mh.services.provider_adapter_router import ProviderAdapterRouter


def build_text_provider_adapter_router() -> ProviderAdapterRouter:
    # Shared-factory instances for the adapter-extension slots (the Ark
    # adapters on the server); empty when the build does not ship it.
    extension_adapters = composition_overrides()
    moonshot_factory = MoonshotClientFactory()
    deepseek_factory = DeepSeekClientFactory()
    qwen_factory = QwenClientFactory()
    zai_factory = ZAIClientFactory()
    return ProviderAdapterRouter(
        openai_adapter=OpenAIChatCompletionsAdapter(OpenAIClientFactory()),
        anthropic_adapter=AnthropicChatCompletionsAdapter(
            client_factory=AnthropicClientFactory(),
            response_assembler=AnthropicResponseAssembler(),
        ),
        openai_responses_adapter=OpenAIResponsesAdapter(OpenAIClientFactory()),
        anthropic_messages_adapter=AnthropicMessagesAdapter(
            client_factory=AnthropicClientFactory()
        ),
        openai_files_adapter=OpenAIFilesAdapter(OpenAIClientFactory()),
        anthropic_files_adapter=AnthropicFilesAdapter(AnthropicClientFactory()),
        moonshot_chat_completions_adapter=MoonshotChatCompletionsAdapter(
            client_factory=moonshot_factory
        ),
        moonshot_llm_adapter=MoonshotLlmAdapter(client_factory=moonshot_factory),
        deepseek_chat_completions_adapter=DeepSeekChatCompletionsAdapter(
            client_factory=deepseek_factory
        ),
        deepseek_llm_adapter=DeepSeekLlmAdapter(client_factory=deepseek_factory),
        qwen_chat_completions_adapter=QwenChatCompletionsAdapter(client_factory=qwen_factory),
        qwen_llm_adapter=QwenLlmAdapter(client_factory=qwen_factory),
        zai_chat_completions_adapter=ZAIChatCompletionsAdapter(client_factory=zai_factory),
        zai_llm_adapter=ZaiLlmAdapter(client_factory=zai_factory),
        **extension_adapters,
    )


__all__ = ["build_text_provider_adapter_router"]
