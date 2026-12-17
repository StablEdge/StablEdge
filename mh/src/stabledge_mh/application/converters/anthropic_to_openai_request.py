"""
Request conversion: Anthropic/Claude Messages request shape → OpenAI Responses API shape.

**Naming note:** "Responses" here means OpenAI's product **Responses API** (``/v1/responses``-style
payloads), not the HTTP *response* body of a call. The output of this module is a **request** DTO
(``OpenAIResponsesRequest``) passed as the *input* to :class:`OpenAIResponsesAdapter`.

- **In:** ``MessagesRequest`` — Anthropic-compatible shape (same for all models at the
  public gateway).
- **Out:** ``OpenAIResponsesRequest`` — maps to an OpenAI Responses *create* request for the
  OpenAI model branch (``responses.create`` and streaming), without a second public API style.

The inverse (OpenAI Responses request → Anthropic message request) is
``request_openai_to_claude`` in ``openai_to_claude_responses.py``.

Reasoning effort resolution
---------------------------
``reasoning`` is derived with the priority below (see :func:`_thinking_to_reasoning`):

1. ``thinking`` absent / ``disabled`` → no ``reasoning`` (unchanged legacy contract).
2. ``MessagesRequest.reasoning_effort`` resolved against the model's
   ``thinking_efforts`` menu (shared resolver
   :func:`app.providers.llm.thinking_gating.apply_thinking_effort`). Without a menu
   the raw id passes through only when it is a tier both bridge upstreams accept.
3. ``thinking.budget_tokens`` hitting the legacy 1024/2048/4096 mapping.
4. The menu default option (``is_default``; first option for legacy menus).
5. ``medium`` (legacy hard-coded fallback when the model has no menu).

A resolved option whose ``wire`` is ``null`` (toggle-only) follows the gateway-wide
"inject no effort field" convention: ``reasoning`` keeps ``summary`` but omits
``effort`` so the upstream applies its model default.
"""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass
from typing import Any, cast

from stabledge_mh.application.converters.thinking_history import (
    DROPPED_HISTORY_BLOCK_TYPES,
    log_unexpected_thinking_drops,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.thinking_efforts import ThinkingEffortOption
from stabledge_mh.providers.llm.responses_tool_strict import (
    RESPONSES_TOOL_KEY_STRICT,
    responses_function_tool_strict,
)
from stabledge_mh.providers.llm.thinking_gating import (
    THINKING_TYPE_ADAPTIVE,
    THINKING_TYPE_DISABLED,
    apply_thinking_effort,
    resolve_menu_authoritative_effort,
)

_BUDGET_TO_EFFORT: dict[int, str] = {
    1024: "low",
    2048: "medium",
    4096: "high",
}

# Legacy fallback tier when neither effort, a mapped budget nor a menu applies.
_FALLBACK_EFFORT = "medium"

# Raw ``reasoning_effort`` ids forwarded when the model has *no* effort menu.
# Restricted to the tiers this bridge already emitted from ``_BUDGET_TO_EFFORT``
# (accepted by both OpenAI and ARK Responses); anything else (``max`` /
# ``xhigh`` / ``minimal`` / typos) is dropped so the upstream never sees an
# unvalidated literal.
_NO_MENU_PASSTHROUGH_EFFORTS: frozenset[str] = frozenset(_BUDGET_TO_EFFORT.values())

_REASONING_KEY_EFFORT = "effort"
_REASONING_KEY_SUMMARY = "summary"
_REASONING_SUMMARY_AUTO = "auto"


@dataclass(frozen=True, slots=True)
class ResponsesEffortMenu:
    """Model-level effort menu handed from the application service to the converter.

    The converter never reads the database: the service projects the
    ``model_config.thinking_efforts`` menu already parsed onto ``RelayContext``
    into this DTO and passes it in explicitly.

    :ivar provider: registry provider of the model (forwarded to the shared
        resolver for call symmetry; resolution itself is provider-agnostic).
    :ivar options: parsed ``thinking_efforts`` menu; empty means no menu.
    """

    provider: ProviderEnum
    options: tuple[ThinkingEffortOption, ...] = ()

    @classmethod
    def from_relay_context(cls, relay_context: RelayContext) -> ResponsesEffortMenu:
        """Project the effort menu carried by ``relay_context`` (built from the model)."""
        return cls(
            provider=relay_context.provider,
            options=tuple(relay_context.thinking_efforts),
        )


def _system_to_instructions(system: str | list[dict[str, Any]] | None) -> str | None:
    """
    Flatten Claude ``system`` blocks into a single instructions string for OpenAI.

    :param system: string, structured blocks, or omitted.
    :return: joined text for ``instructions``, or ``None`` when absent/empty.
    """
    if system is None:
        return None
    if isinstance(system, str):
        return system
    parts: list[str] = []
    for block in system:
        if not isinstance(block, dict):
            continue
        if str(block.get("type") or "") == "text":
            parts.append(str(block.get("text") or ""))
    return "\n".join(parts) if parts else None


def _reasoning_payload(effort: str | None) -> dict[str, Any]:
    """
    Build the Responses ``reasoning`` object (``summary`` is always ``auto``).

    :param effort: resolved effort tier, or ``None`` to omit ``effort`` (null-wire
        menu option: the upstream applies its model default).
    :return: ``reasoning`` dict for ``responses.create``.
    """
    payload: dict[str, Any] = {}
    if effort is not None:
        payload[_REASONING_KEY_EFFORT] = effort
    payload[_REASONING_KEY_SUMMARY] = _REASONING_SUMMARY_AUTO
    return payload


def _no_menu_passthrough_effort(value: str | None) -> str | None:
    """Defensive ladder for a raw ``reasoning_effort`` on a model without a menu."""
    if value is None:
        return None
    text = str(value).strip().lower()
    return text if text in _NO_MENU_PASSTHROUGH_EFFORTS else None


def _budget_to_effort(thinking: dict[str, Any], kind: str) -> str | None:
    """Map ``budget_tokens`` through the legacy table (``adaptive`` carries no budget)."""
    if kind == THINKING_TYPE_ADAPTIVE:
        return None
    budget = int(thinking.get("budget_tokens") or 0)
    return _BUDGET_TO_EFFORT.get(budget)


def _thinking_requested(thinking: dict[str, Any] | None) -> bool | None:
    """Caller's thinking on / off, by the same rule as :func:`_thinking_to_reasoning`.

    ``None`` when not stated, ``False`` for ``disabled``, ``True`` for any other
    type (so ``reasoning`` is present exactly when this is ``True``).
    """
    if not thinking or not isinstance(thinking, dict):
        return None
    return str(thinking.get("type") or "").lower() != THINKING_TYPE_DISABLED


def _thinking_to_reasoning(
    thinking: dict[str, Any] | None,
    *,
    reasoning_effort: str | None = None,
    effort_menu: ResponsesEffortMenu | None = None,
) -> dict[str, Any] | None:
    """
    Map Claude thinking config + ``reasoning_effort`` to OpenAI Responses ``reasoning``.

    Priority (see module docstring): ``reasoning_effort`` resolved against the
    ``thinking_efforts`` menu > ``budget_tokens`` in ``_BUDGET_TO_EFFORT`` > menu
    default option > ``medium``. ``thinking`` absent or ``disabled`` yields ``None``
    regardless of the effort (disabled suppresses every effort source, matching
    :func:`apply_thinking_effort`).

    Menu resolution reuses :func:`apply_thinking_effort` (id match, ``is_default``
    fallback, wire unpacking) and :func:`resolve_menu_authoritative_effort` (menu
    wire forwarded verbatim; only the no-menu passthrough is laddered).

    OpenAI allocates ``reasoning`` items in ``output`` for reasoning models, but the
    human-readable text lives in each item's ``summary`` only when the request sets
    ``summary: "auto"`` (see OpenAI reasoning summaries). Without it, ``summary``
    stays empty while ``usage.output_tokens_details.reasoning_tokens`` may still be
    non-zero. ``summary`` therefore stays on every non-null payload; it does not
    change how many reasoning tokens are spent.

    :param thinking: Claude ``thinking`` object from the gateway request.
    :param reasoning_effort: caller-selected effort id (menu option id).
    :param effort_menu: model effort menu; ``None`` behaves like an empty menu.
    :return: ``reasoning`` dict for ``responses.create``, or ``None`` when off.
    """
    if not thinking or not isinstance(thinking, dict):
        return None
    kind = str(thinking.get("type") or "").lower()
    if kind == THINKING_TYPE_DISABLED:
        return None
    budget_effort = _budget_to_effort(thinking, kind)

    option: ThinkingEffortOption | None = None
    if effort_menu is None:
        resolved_effort = _no_menu_passthrough_effort(reasoning_effort)
    else:
        applied = apply_thinking_effort(
            thinking,
            reasoning_effort,
            list(effort_menu.options),
            effort_menu.provider,
        )
        option = applied.option
        resolved_effort = resolve_menu_authoritative_effort(applied, _no_menu_passthrough_effort)

    if option is None:
        # No menu: a whitelisted raw effort wins, else mapped budget, else medium.
        if resolved_effort is not None:
            return _reasoning_payload(resolved_effort)
        return _reasoning_payload(budget_effort or _FALLBACK_EFFORT)

    requested = (reasoning_effort or "").strip()
    if requested and option.id == requested:
        # Caller's effort id hit the menu: use its wire (None for a null wire).
        return _reasoning_payload(resolved_effort)
    if budget_effort is not None:
        return _reasoning_payload(budget_effort)
    # Menu default option (is_default, or first option for legacy menus).
    return _reasoning_payload(resolved_effort)


def _claude_tools_to_openai(
    tools: list[dict[str, Any]] | None,
) -> list[dict[str, Any]] | None:
    """
    Convert Anthropic tool definitions to OpenAI function tool schema.

    ``strict`` is always written explicitly (see
    :mod:`app.providers.llm.responses_tool_strict`): Anthropic tools are
    non-strict by default while Responses treats a missing ``strict`` as
    strict. ``parameters`` is passed through unchanged.

    :param tools: Claude ``tools`` array or ``None``.
    :return: OpenAI-compatible tool list or ``None`` when empty after filtering.
    """
    if not tools:
        return None
    out: list[dict[str, Any]] = []
    for tool in tools:
        if not isinstance(tool, dict):
            continue
        out.append(
            {
                "type": "function",
                "name": str(tool.get("name") or ""),
                "description": str(tool.get("description") or ""),
                "parameters": tool.get("input_schema") or {"type": "object", "properties": {}},
                RESPONSES_TOOL_KEY_STRICT: responses_function_tool_strict(tool),
            }
        )
    return out or None


def _claude_tool_choice_to_openai(
    tool_choice: str | dict[str, Any] | None,
) -> str | dict[str, Any] | None:
    """
    Map Claude ``tool_choice`` objects/strings to OpenAI Responses tool choice.

    :param tool_choice: Anthropic tool selection policy.
    :return: string or dict accepted by OpenAI ``tool_choice``, or ``None``.
    """
    if tool_choice is None:
        return None
    if isinstance(tool_choice, str):
        return tool_choice
    c_type = str(tool_choice.get("type") or "")
    if c_type == "any":
        return "required"
    if c_type == "none":
        return "none"
    if c_type == "auto":
        return "auto"
    if c_type == "tool":
        return {
            "type": "function",
            "name": str(tool_choice.get("name") or ""),
        }
    if c_type == "required":
        return "required"
    return "auto"


_ROLE_USER = "user"
_ROLE_ASSISTANT = "assistant"

# Responses message content text types: user / system input is ``input_text``;
# assistant history (prior model output) is ``output_text``. OpenAI rejects
# ``input_text`` on assistant history ("Supported values are: 'output_text' and
# 'refusal'"). ARK's SDK typing only
# lists ``input_text`` for message content, so ``ArkResponsesAdapter`` rewrites
# assistant ``output_text`` back to ``input_text`` (the provider difference stays
# in the adapter).
_CONTENT_TYPE_INPUT_TEXT = "input_text"
_CONTENT_TYPE_OUTPUT_TEXT = "output_text"

# Top-level Responses ``input`` item types produced from Claude tool blocks.
# The Responses API only accepts them as standalone ``input`` items, never
# inside a message's ``content`` array (ARK: "input.content.type ... unknown
# type: function_call").
_ITEM_TYPE_FUNCTION_CALL = "function_call"
_ITEM_TYPE_FUNCTION_CALL_OUTPUT = "function_call_output"

_BLOCK_TYPE_TEXT = "text"
_BLOCK_TYPE_TOOL_USE = "tool_use"
_BLOCK_TYPE_TOOL_RESULT = "tool_result"

# Claude thinking-history blocks dropped instead of forwarded upstream, in every
# role (non-assistant occurrences are logged; see ``thinking_history``). A
# Responses ``reasoning`` input item has to carry the upstream's own reasoning
# item (id / encrypted content); the gateway only holds the visible thinking
# text (or Anthropic's opaque ``redacted_thinking`` blob), so it cannot rebuild
# a valid reasoning item. Dropping keeps the turn valid; the model just does not
# see its earlier chain of thought.
_DROPPED_HISTORY_BLOCK_TYPES: frozenset[str] = DROPPED_HISTORY_BLOCK_TYPES


def _text_content_type_for_role(role: str) -> str:
    """Return ``output_text`` for assistant history, ``input_text`` otherwise."""
    if role == _ROLE_ASSISTANT:
        return _CONTENT_TYPE_OUTPUT_TEXT
    return _CONTENT_TYPE_INPUT_TEXT


def _tool_result_output_to_string(content: Any) -> str:
    """
    Flatten Claude ``tool_result.content`` into the Responses ``output`` string.

    Anthropic allows a plain string or a list of content blocks. For a list, all
    ``text`` sub-blocks are joined with ``"\\n"``. Non-text sub-blocks (``image``,
    ``document`` ...) are skipped: ``function_call_output.output`` is a plain
    string on both OpenAI and ARK Responses, with no slot for media. ``is_error``
    does not change the payload; the original text is forwarded as-is.

    :param content: ``tool_result.content`` (string, block list or ``None``).
    :return: output string (never a Python ``repr`` of a list).
    """
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for sub in content:
            if isinstance(sub, dict) and str(sub.get("type") or "") == _BLOCK_TYPE_TEXT:
                parts.append(str(sub.get("text") or ""))
        return "\n".join(parts)
    return str(content)


def _tool_result_to_function_call_output(block: dict[str, Any]) -> dict[str, Any]:
    """
    Map a Claude ``tool_result`` block to a top-level ``function_call_output`` item.

    :param block: Claude ``tool_result`` content block.
    :return: ``{"type": "function_call_output", "call_id", "output"}``.
    """
    raw_content = block.get("content")
    if raw_content is None:
        raw_content = block.get("output")
    return {
        "type": _ITEM_TYPE_FUNCTION_CALL_OUTPUT,
        "call_id": str(block.get("tool_use_id") or block.get("call_id") or ""),
        "output": _tool_result_output_to_string(raw_content),
    }


def _tool_use_to_function_call(block: dict[str, Any]) -> dict[str, Any]:
    """
    Map a Claude assistant ``tool_use`` block to a top-level ``function_call`` item.

    :param block: Claude ``tool_use`` content block.
    :return: ``{"type": "function_call", "call_id", "name", "arguments"}`` where
        ``arguments`` is a JSON string (Responses API contract).
    :raises ValidationException: when ``input`` is not an object.
    """
    raw_input = block.get("input")
    if not isinstance(raw_input, dict):
        raise ValidationException(
            "tool_use block requires object input",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    return {
        "type": _ITEM_TYPE_FUNCTION_CALL,
        "call_id": str(block.get("id") or ""),
        "name": str(block.get("name") or ""),
        "arguments": json.dumps(raw_input),
    }


def _claude_content_block_to_openai(block: dict[str, Any], *, role: str) -> dict[str, Any]:
    """
    Map one inline Claude content block to a Responses message ``content`` part.

    Only ``text`` / ``image`` / ``document`` live inside a message item; tool and
    thinking blocks are split out by :func:`_claude_message_to_openai_items`.

    :param block: single content block from a Claude message.
    :param role: parent Claude message role (selects ``input_text`` / ``output_text``).
    :return: dict with a Responses content part ``type`` (e.g. ``input_text``).
    :raises ValidationException: for unsupported block shapes or media.
    """
    bt = str(block.get("type") or "")
    if not bt:
        raise ValidationException(
            "content block is missing type",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    if bt == _BLOCK_TYPE_TEXT:
        return {"type": _text_content_type_for_role(role), "text": str(block.get("text") or "")}

    if bt == "image":
        src = block.get("source")
        if not isinstance(src, dict):
            raise ValidationException(
                "image block requires source",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        st = str(src.get("type") or "")
        if st == "base64":
            b64 = str(src.get("data") or "")
            mt = str(src.get("media_type") or "image/png")
            data_url = f"data:{mt};base64,{b64}"
            return {
                "type": "input_image",
                "image_url": data_url,
            }
        if st == "url":
            return {
                "type": "input_image",
                "image_url": str(src.get("url") or ""),
            }
        raise ValidationException(
            "unsupported image source for OpenAI Responses API request mapping",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )

    if bt == "document":
        src = block.get("source")
        if not isinstance(src, dict):
            raise ValidationException(
                "document block requires source",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        st = str(src.get("type") or "")
        if st == "base64":
            b64 = str(src.get("data") or "")
            mt = str(src.get("media_type") or "application/pdf")
            if mt != "application/pdf":
                raise ValidationException(
                    "document base64 for OpenAI must be application/pdf in this version",
                    code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                    status_code=422,
                )
            return {
                "type": "input_file",
                "filename": "document.pdf",
                "file_data": b64,
            }
        if st == "url":
            return {
                "type": "input_file",
                "file_url": str(src.get("url") or ""),
            }
        raise ValidationException(
            "unsupported document source for OpenAI Responses API request mapping",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )

    raise ValidationException(
        f"Unsupported Claude content block for OpenAI Responses API request: {bt}",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
        status_code=422,
    )


def _claude_role_to_openai(role: str) -> str:
    """Map a Claude message role to the Responses message role (``system`` → ``user``)."""
    if role in {_ROLE_USER, _ROLE_ASSISTANT}:
        return role
    return _ROLE_USER


def _claude_message_to_openai_items(
    msg: dict[str, Any],
    *,
    dropped_by_role: Counter[str] | None = None,
) -> list[dict[str, Any]]:
    """
    Convert one Claude ``messages[]`` entry into 0..N top-level Responses ``input`` items.

    Blocks are walked in their original order:

    - consecutive ``text`` / ``image`` / ``document`` blocks merge into one
      ``{"role", "content": [...]}`` message item (role unchanged);
    - assistant ``tool_use`` → top-level ``function_call`` item;
    - ``tool_result`` → top-level ``function_call_output`` item;
    - ``thinking`` / ``redacted_thinking`` are dropped in every role (see
      ``_DROPPED_HISTORY_BLOCK_TYPES``); each drop is counted per Claude role
      into ``dropped_by_role`` when given.

    A tool block flushes the pending message item first, so relative order is
    kept and no empty message item is emitted for tool-only messages.

    :param msg: dict with ``role`` and ``content`` (string or block list).
    :param dropped_by_role: optional counter of dropped thinking blocks per role.
    :return: list of Responses ``input`` items.
    :raises ValidationException: when content is neither string nor block list,
        or a block is unsupported.
    """
    role = str(msg.get("role") or _ROLE_USER)
    oai_role = _claude_role_to_openai(role)
    content = msg.get("content")
    if isinstance(content, str):
        if oai_role == _ROLE_USER:
            return [{"role": oai_role, "content": content}]
        return [
            {
                "role": oai_role,
                "content": [{"type": _text_content_type_for_role(role), "text": content}],
            }
        ]
    if not isinstance(content, list):
        raise ValidationException(
            "message content must be str or list of blocks",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )

    items: list[dict[str, Any]] = []
    inline_parts: list[dict[str, Any]] = []

    def flush_inline_parts() -> None:
        if inline_parts:
            items.append({"role": oai_role, "content": list(inline_parts)})
            inline_parts.clear()

    for raw_block in content:
        if not isinstance(raw_block, dict):
            raise ValidationException(
                "content blocks must be objects",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        block = cast(dict[str, Any], raw_block)
        bt = str(block.get("type") or "")
        if bt == _BLOCK_TYPE_TOOL_USE and role == _ROLE_ASSISTANT:
            flush_inline_parts()
            items.append(_tool_use_to_function_call(block))
            continue
        if bt == _BLOCK_TYPE_TOOL_RESULT:
            flush_inline_parts()
            items.append(_tool_result_to_function_call_output(block))
            continue
        if bt in _DROPPED_HISTORY_BLOCK_TYPES:
            if dropped_by_role is not None:
                dropped_by_role[role] += 1
            continue
        inline_parts.append(_claude_content_block_to_openai(block, role=role))
    flush_inline_parts()
    return items


def _input_from_messages(
    messages: list[dict[str, Any]],
    *,
    dropped_by_role: Counter[str] | None = None,
) -> str | list[dict[str, Any]]:
    """
    Build OpenAI Responses ``input`` from a Claude-shaped ``messages`` array.

    :param messages: list of Claude API message dicts.
    :param dropped_by_role: optional counter of dropped thinking blocks per role.
    :return: plain string for the simple single-user case, else a flat list of
        top-level items (messages, ``function_call``, ``function_call_output``).
    """
    if (
        len(messages) == 1
        and str(messages[0].get("role") or "") == _ROLE_USER
        and isinstance(messages[0].get("content"), str)
    ):
        return str(messages[0]["content"])

    items: list[dict[str, Any]] = []
    for message in messages:
        items.extend(_claude_message_to_openai_items(message, dropped_by_role=dropped_by_role))
    return items


async def anthropic_messages_to_openai_responses_request(
    request: MessagesRequest,
    *,
    effort_menu: ResponsesEffortMenu | None = None,
) -> OpenAIResponsesRequest:
    """
    Convert a Claude-shaped ``MessagesRequest`` into an OpenAI Responses request DTO.

    This maps gateway *request* → adapter *request* for the OpenAI model branch only.

    :param request: normalized Messages API payload from application services.
    :param effort_menu: the model's ``thinking_efforts`` menu supplied by the
        service (``None`` = no menu, e.g. the reverse round-trip helpers).
    :return: ``OpenAIResponsesRequest`` passed to ``OpenAIResponsesAdapter``.
    """
    dropped_by_role: Counter[str] = Counter()
    input_payload = _input_from_messages(request.messages, dropped_by_role=dropped_by_role)
    log_unexpected_thinking_drops(
        dropped_by_role,
        target="responses",
        model=request.model,
        trace_id=request.trace_id,
        request_id=request.request_id,
    )
    tools = _claude_tools_to_openai(request.tools)
    tool_choice = _claude_tool_choice_to_openai(request.tool_choice)
    if (isinstance(tool_choice, dict) and str(tool_choice.get("type") or "") == "none") or (
        tool_choice == "none"
    ):
        tools = None
    return OpenAIResponsesRequest(
        trace_id=request.trace_id,
        request_id=request.request_id,
        model=request.model,
        input=input_payload,
        instructions=_system_to_instructions(request.system),
        previous_response_id=None,
        reasoning=_thinking_to_reasoning(
            request.thinking,
            reasoning_effort=request.reasoning_effort,
            effort_menu=effort_menu,
        ),
        tools=tools,
        tool_choice=tool_choice,
        stream=request.stream,
        temperature=request.temperature,
        max_output_tokens=request.max_tokens,
        prompt_cache_key=request.prompt_cache_key,
        thinking_requested=_thinking_requested(request.thinking),
    )
