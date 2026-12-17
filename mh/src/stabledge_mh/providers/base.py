from typing import Protocol

from stabledge_mh.domain.models.chat_completions_request import ChatCompletionsRequest
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.domain.models.file_upload_result import FileUploadResult
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import ImageGenerationResult
from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.llm_result import LlmResult, LlmStreamResult
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.messages_stream_result import (
    MessagesStreamResult,
)
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.openai_responses_result import OpenAIResponsesResult
from stabledge_mh.domain.models.openai_responses_stream_result import (
    OpenAIResponsesStreamResult,
)
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext


class BaseTextAdapter(Protocol):
    async def generate(
        self,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ChatCompletionsResult:
        """
        Execute a chat-completions-shaped request against the upstream vendor API.

        :param request: normalized chat payload from the application layer.
        :param relay_context: tracing, timeout, and model metadata for the call.
        :param credential: API key and base URL bundle for this attempt.
        :return: normalized completion text and usage counters.
        """
        ...


class BaseLlmAdapter(Protocol):
    """统一 LLM Adapter 协议（LlmRequest → LlmResult / LlmStreamResult）。

    供基准 Provider（``general-messages`` / ``general-completions`` /
    ``general-responses``）实现；具体 provider 复制基准目录后只需保证其
    ``llm_adapter.py`` 符合本 protocol，即可被 ``ProviderAdapterRouter.route_llm``
    路由。本 protocol 不绑定具体 wire format —— Builder/Parser 内部决定
    上游协议是 Chat Completions / Messages 还是 Responses。
    """

    async def generate(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmResult:
        """
        Execute one non-streaming LLM call against the upstream vendor API.

        :param request: unified ``LlmRequest`` (Anthropic Messages 形态)。
        :param relay_context: tracing, timeout, and model metadata for the call.
        :param credential: API key and base URL bundle for this attempt.
        :return: unified ``LlmResult`` with Anthropic-shaped content blocks.
        """
        ...

    async def generate_stream(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmStreamResult:
        """
        Execute one streaming LLM call against the upstream vendor API.

        :param request: unified ``LlmRequest`` (Anthropic Messages 形态)。
        :param relay_context: tracing, timeout, and model metadata for the call.
        :param credential: API key and base URL bundle for this attempt.
        :return: ``LlmStreamResult`` yielding unified Anthropic-style events.
        """
        ...


class BaseResponsesAdapter(Protocol):
    async def generate_responses(
        self,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> OpenAIResponsesResult:
        """
        Call the vendor Responses-compatible HTTP API (non-streaming).

        :param request: OpenAI Responses payload including model and input.
        :param relay_context: tracing and timeout metadata.
        :param credential: API key and base URL for the HTTP client.
        :return: structured response with text, usage, and tool calls.
        """
        ...

    async def generate_responses_stream(
        self,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> OpenAIResponsesStreamResult:
        """
        Call the vendor Responses API with streaming enabled.

        :param request: OpenAI Responses payload; stream flag may be forced upstream.
        :param relay_context: tracing and timeout metadata.
        :param credential: API key and base URL for the HTTP client.
        :return: async event iterator plus aggregated usage metadata.
        """
        ...


class BaseFilesAdapter(Protocol):
    async def create_file(
        self,
        *,
        filename: str,
        content: bytes,
        content_type: str | None,
        purpose: str,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> FileUploadResult:
        """
        Upload a file using the provider SDK and return normalized metadata.

        :param filename: original filename for multipart uploads.
        :param content: raw bytes of the file body.
        :param content_type: optional MIME type; providers may default when unknown.
        :param purpose: resolved upload purpose for this provider.
        :param relay_context: tracing, timeout, and model metadata.
        :param credential: API key row for this attempt.
        :return: normalized ``FileUploadResult`` including provider scope.
        """
        ...


class BaseMessagesAdapter(Protocol):
    async def generate_messages(
        self,
        request: MessagesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> MessagesResult:
        """
        Call the Anthropic Messages API (or compatible) without streaming.

        :param request: Claude-shaped messages payload.
        :param relay_context: tracing and timeout metadata.
        :param credential: API key, base URL, and auth style for Anthropic.
        :return: assistant message content and usage.
        """
        ...

    async def generate_messages_stream(
        self,
        request: MessagesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> MessagesStreamResult:
        """
        Call the Messages API with server-sent events enabled.

        :param request: Claude-shaped messages payload with ``stream`` implied or set.
        :param relay_context: tracing and timeout metadata.
        :param credential: API key bundle for the streaming HTTP request.
        :return: async iterator of SSE payloads and usage snapshot.
        """
        ...


class BaseImageGenerationAdapter(Protocol):
    """Protocol for image-generation provider adapters.

    Image-domain adapters live behind ``ImageProviderAdapterRouter`` (not the
    text-only ``ProviderAdapterRouter``); the protocol lives in this module
    so future video / audio adapters can be declared in the same place.
    """

    async def generate_image(
        self,
        request: ImageGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ImageGenerationResult:
        """
        Execute one text-to-image / image-to-image call against the upstream.

        :param request: normalized image-generation payload from the
            application layer.
        :param relay_context: tracing, timeout, and provider-model metadata.
        :param credential: API key bundle for this attempt.
        :return: provider-normalized images plus image-domain usage metric.
        """
        ...


class BaseVisionAdapter(Protocol):
    """Protocol for image-understanding (vision) provider adapters.

    Declared here as a forward shape; concrete adapters land together
    with the ``/v1/image/vision`` route.
    """

    async def analyze_image(
        self,
        request: ImageGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ImageGenerationResult:
        """
        Run vision analysis on the request's reference images.

        Vision support will replace ``ImageGenerationRequest`` /
        ``ImageGenerationResult`` here with vision-specific request/result domain models; declaring the
        protocol shape early keeps registration tables stable.

        :param request: vision payload (reuses the image domain shape as a
            placeholder until dedicated VisionRequest/Result exist).
        :param relay_context: tracing and timeout metadata.
        :param credential: API key bundle for this attempt.
        :return: vision result aligned with image-domain envelope.
        """
        ...
