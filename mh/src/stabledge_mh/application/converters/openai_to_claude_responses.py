"""
OpenAI **Responses API** shapes → Anthropic / Claude-style messages (``request_openai_to_claude``,
``result_openai_to_claude``, streaming helpers).

For the reverse **outbound request** mapping to OpenAI (``MessagesRequest`` → Responses API
*create* payload), see ``anthropic_messages_to_openai_responses_request``.
"""

import json
from typing import Any, AsyncIterator, Literal, cast

from stabledge_mh.application.converters.messages_to_unified_llm import canonical_usage_from_payload
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.openai_responses_result import OpenAIResponsesResult
from stabledge_mh.services.length_limit_stop import responses_messages_stop_reason
from stabledge_mh.utils.openai_media_resolve import (
    build_claude_media_block,
    classify_media_type,
    resolve_openai_media_string,
    validate_claude_source_for_block,
)

CLAUDE_KNOWN_BLOCK_TYPES: frozenset[str] = frozenset(
    {
        "text",
        "image",
        "document",
        "tool_result",
        "tool_use",
    }
)

# Responses stream events that end a turn normally (``incomplete`` = stopped at a
# limit or by a filter) and the one that ends it with an error.
_RESPONSE_COMPLETED_EVENT = "response.completed"
_RESPONSE_INCOMPLETE_EVENT = "response.incomplete"
_RESPONSE_FAILED_EVENT = "response.failed"
_TERMINAL_RESPONSE_EVENTS: frozenset[str] = frozenset(
    {_RESPONSE_COMPLETED_EVENT, _RESPONSE_INCOMPLETE_EVENT}
)


async def request_openai_to_claude(
    request: OpenAIResponsesRequest, max_tokens: int | None = None
) -> MessagesRequest:
    """
    Map an OpenAI Responses *request* DTO to a Claude ``MessagesRequest``.

    :param request: inbound Responses-shaped payload from the unified route.
    :param max_tokens: fallback cap when ``max_output_tokens`` is unset on ``request``.
    :return: ``MessagesRequest`` suitable for Anthropic adapters.
    """
    messages = await _convert_input_to_claude_messages(request.input)
    thinking = _convert_reasoning_to_thinking(request.reasoning)
    tool_choice = _convert_tool_choice(request.tool_choice)
    tools = _convert_tools(request.tools)
    if isinstance(tool_choice, dict) and tool_choice.get("type") == "none":
        tools = None

    return MessagesRequest(
        trace_id=request.trace_id,
        request_id=request.request_id,
        model=request.model,
        messages=messages,
        system=request.instructions,
        tools=tools,
        tool_choice=tool_choice,
        thinking=thinking,
        stream=request.stream,
        temperature=request.temperature,
        max_tokens=request.max_output_tokens if request.max_output_tokens else max_tokens,
    )


def result_openai_to_claude(result: OpenAIResponsesResult) -> MessagesResult:
    """
    Convert a completed OpenAI Responses result into a Claude ``MessagesResult``.

    :param result: normalized OpenAI result including ``output_items`` and usage.
    :return: assistant ``MessagesResult`` with Claude-shaped ``content`` blocks.
    """
    content = _convert_output_items_to_claude_content(result.output_items)
    if not content and result.output_text.strip():
        content.append({"type": "text", "text": result.output_text})
    stop_reason = _map_stop_reason(result, content)
    usage = {
        "input_tokens": int(result.usage.get("input_tokens", 0)),
        "output_tokens": int(result.usage.get("output_tokens", 0)),
        "total_tokens": int(result.usage.get("total_tokens", 0)),
        "reasoning_tokens": int(result.usage.get("reasoning_tokens", 0)),
        "cache_read_input_tokens": int(result.usage.get("cache_read_input_tokens", 0)),
        "cache_creation_input_tokens": int(result.usage.get("cache_creation_input_tokens", 0)),
    }

    return MessagesResult(
        message_id=result.response_id,
        type="message",
        role="assistant",
        content=content,
        provider=result.provider,
        model=result.model,
        stop_reason=stop_reason,
        usage=usage,
        raw_response=result.raw_response or {},
    )


async def stream_openai_to_claude(
    events: AsyncIterator[str | dict[str, Any]],
) -> AsyncIterator[str]:
    """
    Translate OpenAI Responses SSE events into Anthropic Messages SSE JSON strings.

    :param events: upstream stream of dicts or JSON strings from the OpenAI adapter.
    :return: async generator of JSON strings for the gateway SSE response.
    """
    next_index = 0
    item_block_index: dict[str, int] = {}
    output_index_block_index: dict[int, int] = {}
    latest_text_block_index: int | None = None
    blocks_with_delta: set[int] = set()
    # Anthropic requires every content_block_stop to close a block that was
    # started and not yet stopped. Output items without a Claude block (e.g.
    # ``reasoning``) still emit ``output_item.done`` upstream.
    started_blocks: set[int] = set()
    stopped_blocks: set[int] = set()
    has_tool_use = False

    async for event in events:
        payload = _event_to_dict(event)
        if payload is None:
            continue
        event_type = str(payload.get("type", ""))

        if event_type == "response.created":
            yield json.dumps({"type": "message_start", "message": {"type": "message"}})
            continue

        if event_type == "response.output_item.added":
            item = payload.get("item")
            if not isinstance(item, dict):
                continue
            item_type = str(item.get("type") or "")
            if item_type == "message":
                block_index = next_index
                item_id = str(item.get("id") or "")
                output_index = payload.get("output_index")
                if item_id:
                    item_block_index[item_id] = block_index
                if isinstance(output_index, int):
                    output_index_block_index[output_index] = block_index
                yield json.dumps(
                    {
                        "type": "content_block_start",
                        "index": block_index,
                        "content_block": {"type": "text", "text": ""},
                    }
                )
                started_blocks.add(block_index)
                latest_text_block_index = block_index
                next_index += 1
            elif item_type == "function_call":
                call_id = str(item.get("call_id") or item.get("id") or "")
                item_id = str(item.get("id") or "")
                tool_name = str(item.get("name") or "")
                tool_index = next_index
                output_index = payload.get("output_index")
                if call_id:
                    item_block_index[call_id] = tool_index
                # Argument deltas reference the item id (``fc_...``), which
                # differs from ``call_id`` on Responses providers.
                if item_id:
                    item_block_index[item_id] = tool_index
                if isinstance(output_index, int):
                    output_index_block_index[output_index] = tool_index
                started_blocks.add(tool_index)
                has_tool_use = True
                yield json.dumps(
                    {
                        "type": "content_block_start",
                        "index": tool_index,
                        "content_block": {
                            "type": "tool_use",
                            "id": call_id,
                            "name": tool_name,
                            "input": {},
                        },
                    }
                )
                next_index += 1
            continue

        if event_type == "response.output_text.delta":
            delta = payload.get("delta")
            index = _resolve_block_index(
                payload=payload,
                item_block_index=item_block_index,
                output_index_block_index=output_index_block_index,
                fallback_index=latest_text_block_index
                if latest_text_block_index is not None
                else max(0, next_index - 1),
            )
            if isinstance(delta, str):
                blocks_with_delta.add(index)
                yield json.dumps(
                    {
                        "type": "content_block_delta",
                        "index": index,
                        "delta": {"type": "text_delta", "text": delta},
                    }
                )
            continue

        if event_type == "response.function_call_arguments.delta":
            delta = payload.get("delta")
            index = _resolve_block_index(
                payload=payload,
                item_block_index=item_block_index,
                output_index_block_index=output_index_block_index,
                fallback_index=max(0, next_index - 1),
            )
            if isinstance(delta, str):
                blocks_with_delta.add(index)
                yield json.dumps(
                    {
                        "type": "content_block_delta",
                        "index": index,
                        "delta": {"type": "input_json_delta", "partial_json": delta},
                    }
                )
            continue

        if event_type == "response.output_item.done":
            index = _resolve_block_index(
                payload=payload,
                item_block_index=item_block_index,
                output_index_block_index=output_index_block_index,
                fallback_index=max(0, next_index - 1),
            )
            if (
                _references_unmapped_item(
                    payload=payload,
                    item_block_index=item_block_index,
                    output_index_block_index=output_index_block_index,
                )
                or index not in started_blocks
                or index in stopped_blocks
            ):
                # No Claude block was opened for this item (e.g. reasoning),
                # or it is already closed: never emit an unpaired stop.
                continue
            # Parallel function calls may arrive without any argument delta;
            # the completed item then carries the only copy of the payload.
            full_delta = (
                None if index in blocks_with_delta else _completed_item_delta(payload.get("item"))
            )
            if full_delta is not None:
                blocks_with_delta.add(index)
                yield json.dumps(
                    {"type": "content_block_delta", "index": index, "delta": full_delta}
                )
            stopped_blocks.add(index)
            yield json.dumps({"type": "content_block_stop", "index": index})
            continue

        if event_type == _RESPONSE_FAILED_EVENT:
            # The upstream ended the turn with an error: report it as one, never as
            # a normal stop and never as a silent end of stream.
            yield json.dumps(_failed_event_error(payload))
            continue

        if event_type in _TERMINAL_RESPONSE_EVENTS:
            response = payload.get("response")
            if not isinstance(response, dict):
                response = {}
            usage_raw = response.get("usage")
            usage_dict: dict[str, Any] = usage_raw if isinstance(usage_raw, dict) else {}
            for open_index in sorted(started_blocks - stopped_blocks):
                stopped_blocks.add(open_index)
                yield json.dumps({"type": "content_block_stop", "index": open_index})
            # canonical 六键：Responses 把 reasoning 放在 ``output_tokens_details``、
            # cache 放在 ``input_tokens_details``，wire 上必须扁平成 Anthropic 键，
            # 否则 DAB 按 canonical 键读到的 reasoning / cache 恒为 0。
            yield json.dumps(
                {
                    "type": "message_delta",
                    "delta": {
                        "stop_reason": _map_stop_reason_from_completed(
                            response,
                            has_tool_use=has_tool_use,
                            incomplete=event_type == _RESPONSE_INCOMPLETE_EVENT,
                        ),
                        "stop_sequence": None,
                    },
                    "usage": canonical_usage_from_payload(usage_dict),
                }
            )
            yield json.dumps({"type": "message_stop"})
            continue


async def _convert_input_to_claude_messages(
    input_value: str | list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Normalize Responses ``input`` into Claude ``messages`` (roles + content blocks).

    :param input_value: string prompt or structured Responses input list.
    :return: list of ``{"role", "content"}`` dicts for Anthropic.
    """
    if isinstance(input_value, str):
        return [{"role": "user", "content": input_value}]

    messages: list[dict[str, Any]] = []
    for item in input_value:
        tool_entry = _top_level_tool_item_to_claude(item)
        if tool_entry is not None:
            tool_role, tool_block = tool_entry
            _append_claude_blocks(messages, tool_role, [tool_block], from_tool_item=True)
            continue
        role = str(item.get("role") or "user")
        content = item.get("content")
        if isinstance(content, str):
            messages.append({"role": _normalize_role(role), "content": content})
            continue
        if isinstance(content, list):
            mapped_content: list[dict[str, Any]] = []
            for block in content:
                if not isinstance(block, dict):
                    raise ValidationException(
                        "content blocks must be objects",
                        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                        status_code=422,
                    )
                mapped_content.append(await _convert_content_block_to_claude(block))
            _append_claude_blocks(
                messages, _normalize_role(role), mapped_content, from_tool_item=False
            )
    return messages


_TOOL_BLOCK_TYPES: frozenset[str] = frozenset({"tool_use", "tool_result"})


def _top_level_tool_item_to_claude(
    item: dict[str, Any],
) -> tuple[str, dict[str, Any]] | None:
    """
    Map a top-level Responses ``function_call`` / ``function_call_output`` item.

    :param item: one Responses ``input`` item.
    :return: ``(claude_role, block)`` — assistant ``tool_use`` or user
        ``tool_result`` — or ``None`` when ``item`` is not a tool item.
    """
    item_type = str(item.get("type") or "")
    if item_type == "function_call":
        arguments = item.get("arguments")
        parsed: dict[str, Any] = {}
        if isinstance(arguments, str) and arguments:
            try:
                loaded = json.loads(arguments)
            except json.JSONDecodeError:
                loaded = None
            if isinstance(loaded, dict):
                parsed = loaded
        elif isinstance(arguments, dict):
            parsed = dict(arguments)
        return "assistant", {
            "type": "tool_use",
            "id": str(item.get("call_id") or item.get("id") or ""),
            "name": str(item.get("name") or ""),
            "input": parsed,
        }
    if item_type == "function_call_output":
        return "user", {
            "type": "tool_result",
            "tool_use_id": str(item.get("call_id") or ""),
            "content": item.get("output") or "",
        }
    return None


def _append_claude_blocks(
    messages: list[dict[str, Any]],
    role: str,
    blocks: list[dict[str, Any]],
    *,
    from_tool_item: bool,
) -> None:
    """
    Append Claude content blocks, folding tool items into the adjacent same-role turn.

    Responses carries ``function_call`` / ``function_call_output`` as standalone
    items, while Claude keeps them inside the assistant / user message. A tool
    item (or a message item right after one) of the same role is therefore merged
    into the previous message; plain consecutive message items stay separate.

    :param messages: Claude messages built so far (mutated).
    :param role: normalized Claude role of ``blocks``.
    :param blocks: Claude content blocks to append.
    :param from_tool_item: whether ``blocks`` come from a top-level tool item.
    """
    last = messages[-1] if messages else None
    if (
        last is not None
        and last.get("role") == role
        and isinstance(last.get("content"), list)
        and (
            from_tool_item
            or any(
                isinstance(b, dict) and b.get("type") in _TOOL_BLOCK_TYPES for b in last["content"]
            )
        )
    ):
        last["content"].extend(blocks)
        return
    messages.append({"role": role, "content": list(blocks)})


def _reject_openai_file_id(block: dict[str, Any]) -> None:
    """
    Fail fast when OpenAI ``file_id`` references appear (not supported on Claude route).

    :param block: Responses content block dict.
    :raises ValidationException: when ``file_id`` is present.
    """
    fid = block.get("file_id")
    if fid:
        raise ValidationException(
            "file_id is not supported for Messages API requests",
            code=ErrorCodeEnum.FILE_ID_NOT_SUPPORTED,
            status_code=422,
        )


def _extract_openai_image_url(block: dict[str, Any]) -> str | None:
    """
    Read image URL from ``image_url`` string or nested ``{"url": ...}`` object.

    :param block: OpenAI image or image_url content block.
    :return: trimmed URL string or ``None``.
    """
    v = block.get("image_url")
    if isinstance(v, str) and v.strip():
        return v.strip()
    if isinstance(v, dict):
        u = v.get("url")
        if isinstance(u, str) and u.strip():
            return u.strip()
    return None


def _maybe_claude_image_source(block: dict[str, Any]) -> dict[str, Any] | None:
    """
    Return a Claude-compatible ``source`` dict when the block already contains one.

    :param block: content block that may embed a passthrough ``source``.
    :return: source dict or ``None``.
    """
    src = block.get("source")
    if isinstance(src, dict) and str(src.get("type") or "") in {"base64", "url"}:
        return cast(dict[str, Any], src)
    return None


async def _convert_input_image_block(block: dict[str, Any]) -> dict[str, object]:
    """
    Map ``input_image`` to a Claude ``image`` block, resolving URLs/base64 as needed.

    :param block: OpenAI Responses ``input_image`` dict.
    :return: Claude image content block.
    """
    _reject_openai_file_id(block)
    passthrough = _maybe_claude_image_source(block)
    if passthrough is not None:
        validate_claude_source_for_block("image", passthrough)
        return {"type": "image", "source": dict(passthrough)}
    raw = _extract_openai_image_url(block)
    if not raw:
        raise ValidationException(
            "input_image requires image_url or a valid Claude-compatible source",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    media = await resolve_openai_media_string(raw, filename=None)
    kind: Literal["image", "document"] = classify_media_type(media.media_type)
    if kind != "image":
        raise ValidationException(
            "input_image must resolve to an image type",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    return build_claude_media_block("image", media)


async def _convert_input_file_block(block: dict[str, Any]) -> dict[str, object]:
    """
    Map ``input_file`` to a Claude ``document`` block (PDF-only in this version).

    :param block: OpenAI Responses ``input_file`` dict.
    :return: Claude document content block.
    """
    _reject_openai_file_id(block)
    raw: str | None = None
    filename: str | None = None
    if block.get("file_url"):
        raw = str(block.get("file_url") or "").strip()
        filename = block.get("filename")
        if isinstance(filename, str):
            filename = filename.strip() or None
    elif block.get("file_data"):
        raw = str(block.get("file_data") or "").strip()
        filename = block.get("filename")
        if not isinstance(filename, str) or not filename.strip():
            raise ValidationException(
                "input_file with file_data requires filename",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        filename = filename.strip()
    else:
        raise ValidationException(
            "input_file requires file_url or file_data",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    if not raw:
        raise ValidationException(
            "input_file reference is empty",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    media = await resolve_openai_media_string(raw, filename=filename)
    if media.media_type != "application/pdf":
        raise ValidationException(
            "input_file only supports application/pdf in this version; "
            "extract text and send input_text for other formats",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    return build_claude_media_block("document", media)


async def _convert_chat_file_block(block: dict[str, Any]) -> dict[str, object]:
    """
    Map chat-completions-style ``file`` blocks to Claude image or document blocks.

    :param block: legacy ``file`` wrapper with embedded base64 data.
    :return: Claude ``image`` or ``document`` block depending on resolved MIME type.
    """
    _reject_openai_file_id(block)
    fd = block.get("file")
    if isinstance(fd, dict) and fd.get("file_id"):
        raise ValidationException(
            "file_id is not supported for Messages API requests",
            code=ErrorCodeEnum.FILE_ID_NOT_SUPPORTED,
            status_code=422,
        )
    if not isinstance(fd, dict):
        raise ValidationException(
            "file content block requires a file object",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    raw = fd.get("file_data") or fd.get("data")
    if not isinstance(raw, str) or not raw.strip():
        raise ValidationException(
            "file block requires file_data",
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )
    filename = fd.get("filename") or fd.get("name")
    if isinstance(filename, str):
        filename = filename.strip() or None
    media = await resolve_openai_media_string(raw.strip(), filename=filename)
    kind: Literal["image", "document"] = classify_media_type(media.media_type)
    return build_claude_media_block(kind, media)


def _validate_claude_passthrough_block(block: dict[str, Any]) -> dict[str, Any]:
    """
    Validate and copy Claude-native blocks that appear inside Responses ``input``.

    :param block: content block already in Claude shape.
    :return: sanitized block dict.
    :raises ValidationException: on malformed passthrough payloads.
    """
    bt = str(block.get("type") or "")
    if bt == "text":
        if "text" not in block:
            raise ValidationException(
                "invalid text block",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        return {"type": "text", "text": str(block.get("text") or "")}
    if bt == "tool_result":
        return {
            "type": "tool_result",
            "tool_use_id": str(block.get("tool_use_id") or block.get("call_id") or ""),
            "content": block.get("content") or block.get("output") or "",
        }
    if bt == "tool_use":
        raw_input = block.get("input")
        if not isinstance(raw_input, dict):
            raise ValidationException(
                "tool_use block requires object input",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        return {
            "type": "tool_use",
            "id": str(block.get("id") or ""),
            "name": str(block.get("name") or ""),
            "input": dict(raw_input),
        }
    if bt == "image":
        src = block.get("source")
        if not isinstance(src, dict):
            raise ValidationException(
                "image block requires source",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        validate_claude_source_for_block("image", cast(dict[str, object], src))
        return {"type": "image", "source": dict(src)}
    if bt == "document":
        src = block.get("source")
        if not isinstance(src, dict):
            raise ValidationException(
                "document block requires source",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        validate_claude_source_for_block("document", cast(dict[str, object], src))
        return {"type": "document", "source": dict(src)}
    raise ValidationException(
        f"unsupported Claude content block for passthrough: {bt}",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
        status_code=422,
    )


async def _convert_content_block_to_claude(block: dict[str, Any]) -> dict[str, Any]:
    """
    Dispatch a single OpenAI/Claude content block to the appropriate mapper.

    :param block: Responses or mixed-format content block.
    :return: Claude ``messages[].content[]`` element.
    :raises ValidationException: for unknown types or invalid media.
    """
    block_type = str(block.get("type") or "")
    if not block_type:
        raise ValidationException(
            "content block is missing type",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )

    # ``output_text`` is the Responses type for assistant history text.
    if block_type in {"input_text", "output_text", "text"}:
        return {"type": "text", "text": str(block.get("text") or "")}

    if block_type in {"function_call_output", "tool_result"}:
        return {
            "type": "tool_result",
            "tool_use_id": str(block.get("call_id") or block.get("tool_use_id") or ""),
            "content": block.get("output") or block.get("content") or "",
        }

    if block_type == "input_image":
        return cast(dict[str, Any], await _convert_input_image_block(block))

    if block_type == "input_file":
        return cast(dict[str, Any], await _convert_input_file_block(block))

    if block_type == "image_url":
        _reject_openai_file_id(block)
        raw = _extract_openai_image_url(block)
        if not raw:
            raise ValidationException(
                "image_url block requires a url",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        media = await resolve_openai_media_string(raw, filename=None)
        kind = classify_media_type(media.media_type)
        if kind != "image":
            raise ValidationException(
                "image_url must resolve to an image type",
                code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                status_code=422,
            )
        return cast(dict[str, Any], build_claude_media_block("image", media))

    if block_type == "file":
        return cast(dict[str, Any], await _convert_chat_file_block(block))

    if block_type in CLAUDE_KNOWN_BLOCK_TYPES:
        return _validate_claude_passthrough_block(block)

    raise ValidationException(
        f"Unsupported content block type: {block_type}",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
        status_code=422,
    )


def _normalize_role(role: str) -> str:
    """
    Coerce OpenAI-style roles to Claude-allowed ``user`` / ``assistant`` values.

    :param role: raw role string from Responses input.
    :return: normalized role for Anthropic Messages.
    """
    if role in {"system", "developer"}:
        return "user"
    if role not in {"user", "assistant"}:
        return "user"
    return role


def _convert_tools(tools: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
    """
    Convert OpenAI function tools to Anthropic tool definitions.

    :param tools: Responses ``tools`` list or ``None``.
    :return: Claude ``tools`` list or ``None`` when empty.
    """
    if tools is None:
        return None
    converted: list[dict[str, Any]] = []
    for tool in tools:
        if not isinstance(tool, dict):
            continue
        if str(tool.get("type") or "") != "function":
            continue
        converted.append(
            {
                "name": str(tool.get("name") or ""),
                "description": str(tool.get("description") or ""),
                "input_schema": tool.get("parameters") or {"type": "object"},
            }
        )
    return converted


def _convert_tool_choice(
    tool_choice: str | dict[str, Any] | None,
) -> str | dict[str, Any] | None:
    """
    Map OpenAI ``tool_choice`` to Anthropic ``tool_choice`` objects.

    :param tool_choice: string or structured OpenAI policy.
    :return: Claude tool choice dict/string or ``None``.
    """
    if tool_choice is None:
        return None
    if isinstance(tool_choice, str):
        if tool_choice == "auto":
            return {"type": "auto"}
        if tool_choice == "required":
            return {"type": "any"}
        if tool_choice == "none":
            return {"type": "none"}
        return {"type": "auto"}

    choice_type = str(tool_choice.get("type") or "")
    if choice_type == "function":
        return {"type": "tool", "name": str(tool_choice.get("name") or "")}
    if choice_type in {"auto", "none", "required", "any", "tool"}:
        if choice_type == "required":
            return {"type": "any"}
        return {"type": choice_type}
    return {"type": "auto"}


def _convert_reasoning_to_thinking(
    reasoning: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """
    Map OpenAI Responses ``reasoning.effort`` back to Claude ``thinking`` config.

    :param reasoning: OpenAI reasoning object from the request.
    :return: Claude ``thinking`` dict with ``budget_tokens`` or ``None``.
    """
    if not isinstance(reasoning, dict):
        return None
    effort = str(reasoning.get("effort") or "").lower()
    budget_map = {"low": 1024, "medium": 2048, "high": 4096}
    budget = budget_map.get(effort, 2048)
    return {"type": "enabled", "budget_tokens": budget}


def _convert_output_items_to_claude_content(
    output_items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Flatten Responses ``output`` items into Claude assistant ``content`` blocks.

    :param output_items: parsed ``output`` array from a completed response.
    :return: list of ``thinking``, ``text``, and ``tool_use`` blocks (order preserved).
    """
    content: list[dict[str, Any]] = []
    for item in output_items:
        item_type = str(item.get("type") or "")
        if item_type == "reasoning":
            thinking_text = _reasoning_output_item_to_thinking_text(item)
            if thinking_text:
                content.append({"type": "thinking", "thinking": thinking_text})
        elif item_type == "message":
            item_content = item.get("content")
            if not isinstance(item_content, list):
                continue
            for block in item_content:
                if not isinstance(block, dict):
                    continue
                block_type = str(block.get("type") or "")
                if block_type in {"output_text", "text"}:
                    content.append({"type": "text", "text": str(block.get("text") or "")})
        elif item_type == "function_call":
            arguments = item.get("arguments")
            parsed_arguments: dict[str, Any] = {}
            if isinstance(arguments, str):
                try:
                    loaded = json.loads(arguments)
                    if isinstance(loaded, dict):
                        parsed_arguments = loaded
                except json.JSONDecodeError:
                    parsed_arguments = {}
            content.append(
                {
                    "type": "tool_use",
                    "id": str(item.get("call_id") or item.get("id") or ""),
                    "name": str(item.get("name") or ""),
                    "input": parsed_arguments,
                }
            )
    return content


def _reasoning_output_item_to_thinking_text(item: dict[str, Any]) -> str:
    """Extract visible reasoning from a Responses ``output`` reasoning item.

    Qwen/DashScope document ``summary`` → ``summary_text``. OpenAI may use the same
    ``summary`` shape and/or a ``content`` list of ``reasoning_text`` blocks.
    """

    parts: list[str] = []
    summary = item.get("summary")
    if isinstance(summary, list):
        for entry in summary:
            if not isinstance(entry, dict):
                continue
            if str(entry.get("type") or "") == "summary_text":
                parts.append(str(entry.get("text") or ""))
    raw_content = item.get("content")
    if isinstance(raw_content, list):
        for entry in raw_content:
            if not isinstance(entry, dict):
                continue
            if str(entry.get("type") or "") == "reasoning_text":
                parts.append(str(entry.get("text") or ""))
    return "\n".join(parts).strip()


def _map_stop_reason(result: OpenAIResponsesResult, content: list[dict[str, Any]]) -> str:
    """
    Derive Anthropic ``stop_reason`` from non-streaming Responses metadata.

    :param result: completed OpenAI result including ``status``.
    :param content: assistant content blocks after conversion.
    :return: Claude stop reason string.
    """
    if any(item.get("type") == "tool_use" for item in content):
        return "tool_use"
    if result.status == "incomplete":
        return responses_messages_stop_reason(result.raw_response or {})
    return "end_turn"


def _map_stop_reason_from_completed(
    response: dict[str, Any],
    *,
    has_tool_use: bool = False,
    incomplete: bool = False,
) -> str:
    """
    Map streaming ``response.completed`` payload to Claude ``stop_reason``.

    Mirrors the non-streaming ``_map_stop_reason``: any function call wins,
    because Responses reports ``status=completed`` for tool-call turns.

    :param response: nested ``response`` object from the completed SSE event.
    :param has_tool_use: whether a ``tool_use`` block was streamed.
    :param incomplete: the terminal event was ``response.incomplete``.
    :return: ``tool_use``, ``max_tokens``, ``refusal`` or ``end_turn`` stop reason.
    """
    if has_tool_use:
        return "tool_use"
    output = response.get("output")
    if isinstance(output, list) and any(
        isinstance(item, dict) and item.get("type") == "function_call" for item in output
    ):
        return "tool_use"
    status = str(response.get("status") or "")
    if incomplete or status == "incomplete":
        return responses_messages_stop_reason(response)
    return "end_turn"


def _failed_event_error(payload: dict[str, Any]) -> dict[str, Any]:
    """Anthropic ``error`` event for a Responses ``response.failed`` event.

    :param payload: the ``response.failed`` event.
    :return: ``{"type": "error", "error": {...}}`` keeping the upstream code / message.
    """
    response = payload.get("response")
    upstream = response.get("error") if isinstance(response, dict) else None
    if not isinstance(upstream, dict):
        upstream = {}
    message = str(upstream.get("message") or "upstream response failed")
    error: dict[str, Any] = {"type": "api_error", "message": message}
    if upstream:
        error["upstream_error"] = {
            "code": upstream.get("code"),
            "message": upstream.get("message"),
        }
    return {"type": "error", "error": error}


def _completed_item_delta(item: Any) -> dict[str, Any] | None:
    """Build a Claude delta carrying a completed Responses item's full payload."""
    if not isinstance(item, dict):
        return None
    item_type = str(item.get("type") or "")
    if item_type == "function_call":
        arguments = item.get("arguments")
        if isinstance(arguments, str) and arguments:
            return {"type": "input_json_delta", "partial_json": arguments}
        return None
    if item_type == "message":
        content = item.get("content")
        if not isinstance(content, list):
            return None
        text = "".join(
            str(part.get("text") or "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "output_text"
        )
        if text:
            return {"type": "text_delta", "text": text}
    return None


def _event_to_dict(event: str | dict[str, Any]) -> dict[str, Any] | None:
    """
    Parse a stream chunk into a dict when the adapter yields strings or dicts.

    :param event: raw stream element.
    :return: event dict or ``None`` when unparsable.
    """
    if isinstance(event, dict):
        return event
    if isinstance(event, str):
        try:
            payload = json.loads(event)
        except json.JSONDecodeError:
            return None
        if isinstance(payload, dict):
            return payload
    return None


def _references_unmapped_item(
    payload: dict[str, Any],
    item_block_index: dict[str, int],
    output_index_block_index: dict[int, int],
) -> bool:
    """Return True when the event names an output item that has no Claude block."""
    item_id = payload.get("item_id")
    if not isinstance(item_id, str):
        item = payload.get("item")
        item_id = item.get("id") if isinstance(item, dict) else None
    output_index = payload.get("output_index")
    has_item_id = isinstance(item_id, str) and bool(item_id)
    has_output_index = isinstance(output_index, int)
    if not has_item_id and not has_output_index:
        return False
    if has_item_id and item_id in item_block_index:
        return False
    if has_output_index and output_index in output_index_block_index:
        return False
    return True


def _resolve_block_index(
    payload: dict[str, Any],
    item_block_index: dict[str, int],
    output_index_block_index: dict[int, int],
    fallback_index: int,
) -> int:
    """
    Resolve Anthropic ``content_block_*`` index from OpenAI item/output identifiers.

    :param payload: SSE event body referencing an output item.
    :param item_block_index: map of OpenAI item id → Claude block index.
    :param output_index_block_index: map of output_index → Claude block index.
    :param fallback_index: index used when identifiers are missing.
    :return: integer block index for ``content_block_delta`` / ``stop`` events.
    """
    item_id = payload.get("item_id")
    if not isinstance(item_id, str):
        item = payload.get("item")
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            item_id = item.get("id")
    if isinstance(item_id, str) and item_id in item_block_index:
        return item_block_index[item_id]
    output_index = payload.get("output_index")
    if isinstance(output_index, int) and output_index in output_index_block_index:
        return output_index_block_index[output_index]
    return fallback_index
