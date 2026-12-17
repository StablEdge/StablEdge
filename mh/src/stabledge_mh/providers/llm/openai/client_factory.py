import json
from dataclasses import dataclass, field
from typing import Any, AsyncIterator

from stabledge_mh.config.constants import PROVIDER_SDK_MAX_RETRIES
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.openai.openai_responses_schema import (
    OpenAIChatCompletionResult,
    OpenAIResponsesResult,
)
from stabledge_mh.services.cache_usage import cache_usage_from_payload

logger = get_logger("model_hub.openai_client")


@dataclass(slots=True)
class OpenAIProviderClient:
    """
    Thin wrapper around ``AsyncOpenAI`` plus direct ``httpx`` streaming for Responses.

    :ivar api_key: bearer token for upstream OpenAI-compatible APIs.
    :ivar timeout_seconds: HTTP client timeout budget in seconds.
    :ivar base_url: configured upstream origin without the ``/v1`` suffix (added for SDK).
    """

    api_key: str
    timeout_seconds: int
    base_url: str
    _client: Any = field(init=False, repr=False)

    def __post_init__(self) -> None:
        """
        Instantiate ``AsyncOpenAI`` with ``{base_url}/v1`` as the SDK base URL.

        :raises RuntimeError: when the ``openai`` package is not installed.
        """
        sdk_base_url = _base_url_with_v1(self.base_url)
        try:
            from openai import AsyncOpenAI
        except ModuleNotFoundError as exc:
            raise RuntimeError(
                "OpenAI SDK is required for OpenAI provider calls. Install it with `pip install openai`."
            ) from exc
        self._client = AsyncOpenAI(
            api_key=self.api_key,
            timeout=self.timeout_seconds,
            base_url=sdk_base_url,
            # Pinned (was the SDK default 2); see PROVIDER_SDK_MAX_RETRIES for
            # the per-request worst-case call formula.
            max_retries=PROVIDER_SDK_MAX_RETRIES,
        )

    async def chat_completions_generate(
        self,
        model: str,
        messages: list[dict[str, Any]],
        temperature: float,
        max_tokens: int | None = None,
        tools: list[dict[str, Any]] | None = None,
    ) -> OpenAIChatCompletionResult:
        """
        Call ``POST /v1/chat/completions`` via the OpenAI SDK.

        :param model: upstream vendor model name.
        :param messages: chat turns as simple role/content dicts.
        :param temperature: sampling temperature forwarded to the API.
        :param max_tokens: maximum tokens to generate; ``None`` leaves the field
            out so the upstream applies its own default (P-036b).
        :return: parsed completion text, finish reason, and usage counters.
        """
        request_url = _resolve_chat_completions_url(self.base_url)
        logger.info(
            "upstream request start provider_protocol=openai endpoint=chat_completions method=POST url=%s model=%s",
            request_url,
            model,
        )
        request_body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
        }
        if max_tokens is not None:
            request_body["max_tokens"] = max_tokens
        if tools:
            request_body["tools"] = tools
            request_body["tool_choice"] = "auto"
        response = await self._client.chat.completions.create(**request_body)
        payload = self._to_dict(response)
        choices = payload.get("choices") or []
        first_choice = choices[0] if choices else {}
        finish_reason = str(first_choice.get("finish_reason") or "stop")
        message = first_choice.get("message") or {}
        output_text = self._extract_chat_message_text(message)
        usage = payload.get("usage") or {}
        input_tokens = int(usage.get("prompt_tokens", 0))
        output_tokens = int(usage.get("completion_tokens", 0))
        total_tokens = int(usage.get("total_tokens", input_tokens + output_tokens))
        return OpenAIChatCompletionResult(
            output_text=output_text,
            finish_reason=finish_reason,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=total_tokens,
            raw_response=payload,
            tool_calls=message.get("tool_calls")
            if isinstance(message.get("tool_calls"), list)
            else [],
        )

    @staticmethod
    def _extract_chat_message_text(message: dict[str, Any]) -> str:
        """
        Flatten assistant ``message.content`` from string or multipart content list.

        :param message: ``choices[].message`` object from a chat completion payload.
        :return: concatenated visible text, stripped of outer whitespace.
        """
        content = message.get("content")
        if isinstance(content, str):
            return content.strip()
        if isinstance(content, list):
            parts: list[str] = []
            for item in content:
                if isinstance(item, dict) and item.get("type") in {
                    "text",
                    "output_text",
                }:
                    text = item.get("text")
                    if isinstance(text, str):
                        parts.append(text)
            return "".join(parts).strip()
        return ""

    @staticmethod
    def _to_dict(response: Any) -> dict[str, Any]:
        """
        Normalize SDK model objects or raw dicts to plain JSON dicts.

        :param response: SDK return value or dict from ``responses.create``.
        :return: JSON-serializable mapping.
        """
        if isinstance(response, dict):
            return response
        if hasattr(response, "model_dump"):
            return response.model_dump(mode="json", warnings=False)
        return {}

    async def responses_generate(
        self,
        model: str,
        input_payload: str | list[dict[str, Any]],
        instructions: str | None = None,
        previous_response_id: str | None = None,
        reasoning: dict[str, Any] | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        stream: bool | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
        prompt_cache_key: str | None = None,
    ) -> OpenAIResponsesResult:
        """
        Invoke ``client.responses.create`` and normalize the JSON payload.

        :param model: upstream Responses model id.
        :param input_payload: string or structured ``input`` list per OpenAI API.
        :param instructions: optional system instructions field.
        :param previous_response_id: optional continuation id.
        :param reasoning: optional reasoning config object.
        :param tools: optional tool definitions.
        :param tool_choice: optional tool selection policy.
        :param stream: forwarded when the API accepts non-stream create (rare).
        :param temperature: sampling temperature.
        :param max_output_tokens: cap on generated tokens.
        :return: ``OpenAIResponsesResult`` with text, items, tool calls, and usage.
        """
        request_body: dict[str, Any] = {
            "model": model,
            "input": input_payload,
        }
        if instructions is not None:
            request_body["instructions"] = instructions
        if previous_response_id is not None:
            request_body["previous_response_id"] = previous_response_id
        if reasoning is not None:
            request_body["reasoning"] = reasoning
        if tools is not None:
            request_body["tools"] = tools
        if tool_choice is not None:
            request_body["tool_choice"] = tool_choice
        if stream is not None:
            request_body["stream"] = stream
        if temperature is not None:
            request_body["temperature"] = temperature
        if max_output_tokens is not None:
            request_body["max_output_tokens"] = max_output_tokens
        if prompt_cache_key is not None:
            request_body["prompt_cache_key"] = prompt_cache_key

        response = await self._client.responses.create(**request_body)
        payload = self._to_dict(response)
        output_text = self._extract_responses_output_text(payload)
        output_items = self._extract_responses_output_items(payload)
        tool_calls = self._extract_responses_tool_calls(output_items)
        usage = payload.get("usage") or {}
        output_details = usage.get("output_tokens_details") or {}
        input_tokens = int(usage.get("input_tokens", 0))
        output_tokens = int(usage.get("output_tokens", 0))
        total_tokens = int(usage.get("total_tokens", input_tokens + output_tokens))
        reasoning_tokens = _first_token_alias(output_details, usage)
        cache_usage = cache_usage_from_payload(usage)
        return OpenAIResponsesResult(
            response_id=str(payload.get("id")) if payload.get("id") is not None else None,
            status=str(payload.get("status") or "completed"),
            output_text=output_text,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=total_tokens,
            reasoning_tokens=reasoning_tokens,
            cache_read_input_tokens=cache_usage["cache_read_input_tokens"],
            cache_creation_input_tokens=cache_usage["cache_creation_input_tokens"],
            output_items=output_items,
            tool_calls=tool_calls,
            raw_response=payload,
        )

    async def responses_stream_generate(
        self,
        model: str,
        input_payload: str | list[dict[str, Any]],
        instructions: str | None = None,
        previous_response_id: str | None = None,
        reasoning: dict[str, Any] | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        stream: bool | None = None,
        temperature: float | None = None,
        max_output_tokens: int | None = None,
        prompt_cache_key: str | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """
        Stream Responses events over ``httpx`` SSE lines (``data: …``).

        :param model: upstream Responses model id.
        :param input_payload: string or structured ``input`` list.
        :param instructions: optional system instructions field.
        :param previous_response_id: optional continuation id.
        :param reasoning: optional reasoning config object.
        :param tools: optional tool definitions.
        :param tool_choice: optional tool selection policy.
        :param stream: when ``None``, forces ``stream: true`` in the JSON body.
        :param temperature: sampling temperature.
        :param max_output_tokens: cap on generated tokens.
        :return: async iterator of parsed JSON event dicts (not including ``[DONE]``).
        :raises RuntimeError: when ``httpx`` is missing or HTTP status is an error
            (with ``status_code`` attribute set on the exception).
        """
        try:
            import httpx
        except ModuleNotFoundError as exc:
            raise RuntimeError("httpx is required for OpenAI responses streaming.") from exc

        request_body: dict[str, Any] = {
            "model": model,
            "input": input_payload,
            "stream": True if stream is None else stream,
        }
        if instructions is not None:
            request_body["instructions"] = instructions
        if previous_response_id is not None:
            request_body["previous_response_id"] = previous_response_id
        if reasoning is not None:
            request_body["reasoning"] = reasoning
        if tools is not None:
            request_body["tools"] = tools
        if tool_choice is not None:
            request_body["tool_choice"] = tool_choice
        if temperature is not None:
            request_body["temperature"] = temperature
        if max_output_tokens is not None:
            request_body["max_output_tokens"] = max_output_tokens
        if prompt_cache_key is not None:
            request_body["prompt_cache_key"] = prompt_cache_key

        request_url = _resolve_responses_url(self.base_url)
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        async def _iterate() -> AsyncIterator[dict[str, Any]]:
            """
            Inner generator that owns the HTTP stream lifecycle.

            :return: parsed SSE JSON events from the Responses stream.
            """
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as http_client:
                async with http_client.stream(
                    "POST",
                    request_url,
                    headers=headers,
                    json=request_body,
                ) as response:
                    if response.status_code >= 400:
                        body = (await response.aread()).decode("utf-8", errors="replace")
                        error = RuntimeError(body or "openai stream request failed")
                        setattr(error, "status_code", response.status_code)
                        raise error

                    async for line in response.aiter_lines():
                        if not line:
                            continue
                        if not line.startswith("data:"):
                            continue
                        payload = line[len("data:") :].strip()
                        if payload == "[DONE]":
                            break
                        try:
                            event = json.loads(payload)
                        except json.JSONDecodeError:
                            continue
                        if isinstance(event, dict):
                            yield event

        return _iterate()

    @staticmethod
    def _extract_responses_output_text(payload: dict[str, Any]) -> str:
        """
        Collect assistant-visible text from either ``output_text`` or ``output`` items.

        :param payload: raw Responses API JSON body.
        :return: concatenated user-visible assistant text.
        """
        output_text = payload.get("output_text")
        if isinstance(output_text, str) and output_text.strip():
            return output_text.strip()

        output = payload.get("output")
        if not isinstance(output, list):
            return ""
        parts: list[str] = []
        for item in output:
            if not isinstance(item, dict):
                continue
            content = item.get("content")
            if not isinstance(content, list):
                continue
            for content_item in content:
                if not isinstance(content_item, dict):
                    continue
                if content_item.get("type") in {"output_text", "text"}:
                    text = content_item.get("text")
                    if isinstance(text, str):
                        parts.append(text)
        return "".join(parts).strip()

    @staticmethod
    def _extract_responses_output_items(
        payload: dict[str, Any],
    ) -> list[dict[str, Any]]:
        """
        Return the ``output`` array filtered to dict elements only.

        :param payload: raw Responses API JSON body.
        :return: list of output item dicts (may be empty).
        """
        output = payload.get("output")
        if not isinstance(output, list):
            return []
        return [item for item in output if isinstance(item, dict)]

    @staticmethod
    def _extract_responses_tool_calls(
        output_items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """
        Extract normalized function call dicts from Responses ``output`` items.

        :param output_items: parsed ``output`` list entries.
        :return: list of ``{id, name, arguments}`` tool call dicts.
        """
        tool_calls: list[dict[str, Any]] = []
        for item in output_items:
            item_type = str(item.get("type") or "")
            if item_type != "function_call":
                continue
            call_id = item.get("call_id")
            name = item.get("name")
            arguments = item.get("arguments")
            if call_id is None or name is None:
                continue
            tool_calls.append(
                {
                    "id": str(call_id),
                    "name": str(name),
                    "arguments": str(arguments) if arguments is not None else "{}",
                }
            )
        return tool_calls

    async def files_create(
        self,
        file: tuple[str, bytes, str],
        purpose: str,
    ) -> dict[str, Any]:
        """
        Call ``client.files.create`` to upload a file to the OpenAI Files API.

        :param file: ``(filename, content, content_type)`` tuple for the SDK.
        :param purpose: OpenAI file purpose (e.g. ``user_data``, ``assistants``).
        :return: parsed JSON object for the created file.
        """
        response = await self._client.files.create(
            file=file,
            purpose=purpose,  # type: ignore[arg-type]
        )
        return self._to_dict(response)


class OpenAIClientFactory:
    def create(
        self,
        api_key: str,
        timeout_seconds: int,
        *,
        base_url: str,
    ) -> OpenAIProviderClient:
        """
        Construct an ``OpenAIProviderClient`` for a single credential attempt.

        :param api_key: secret token for Authorization header / SDK.
        :param timeout_seconds: per-request timeout budget.
        :param base_url: upstream base URL from persistence (without ``/v1``).
        :return: client ready for chat or Responses calls.
        :raises ConfigurationException: when ``base_url`` is empty.
        """
        if not base_url:
            raise ConfigurationException("OpenAI provider base_url is empty")
        return OpenAIProviderClient(
            api_key=api_key,
            timeout_seconds=timeout_seconds,
            base_url=base_url,
        )


def _first_token_alias(*mappings: dict[str, Any]) -> int:
    for mapping in mappings:
        if not isinstance(mapping, dict):
            continue
        for key in ("reasoning_tokens", "thinking_tokens", "thoughts_tokens"):
            value = mapping.get(key)
            if value is None:
                continue
            try:
                return int(value)
            except (TypeError, ValueError):
                return 0
    return 0


def _resolve_responses_url(base_url: str) -> str:
    """
    Build the non-SDK streaming URL ``{base}/v1/responses``.

    :param base_url: configured provider origin (same as stored credential base).
    :return: absolute URL for ``httpx`` streaming requests.
    """
    return f"{_base_url_with_v1(base_url)}/responses"


def _resolve_chat_completions_url(base_url: str) -> str:
    """
    Build the SDK-backed chat-completions URL for diagnostics.

    :param base_url: configured provider origin (without ``/v1``).
    :return: absolute URL the OpenAI SDK targets for chat completions.
    """
    return f"{_base_url_with_v1(base_url)}/chat/completions"


def _base_url_with_v1(base_url: str) -> str:
    """
    Normalize an OpenAI-compatible base URL so it has exactly one trailing ``/v1``.

    Some providers document base URLs with ``/v1`` included, while this gateway's
    older rows store the provider origin without it.
    """
    clean = base_url.rstrip("/")
    if clean.endswith("/v1"):
        return clean
    return f"{clean}/v1"
