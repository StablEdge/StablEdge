"""
Normalize Anthropic Messages ``content`` blocks to explicit per-type field allowlists for public API.

Each normalizer function accepts a raw upstream content block dict and returns a
whitelisted copy that only contains fields defined in the official Claude API spec.

Unknown block types are handled by :func:`_normalize_fallback` using ``_FALLBACK_KEYS``
as the allowlist, ensuring forward-compatibility when Anthropic adds new block types.

Whitelist field selection strategy
==================================
Fields in ``_FALLBACK_KEYS`` are sourced from three places:

1. **Existing normalizers** — every field already handled by a dedicated normalizer
   is included so that unknown block types still receive the same treatment.

2. **Claude API spec** (https://docs.anthropic.com/en/api/messages) — all fields
   declared on each ``ContentBlock`` variant (``type``, ``text``, ``source``,
   ``media_type``, ``cache_control``, ``caller``, ``title``, ``context``, etc.).

3. **litellm reference** (``litellm/llms/anthropic/common_utils.py``,
   ``litellm/llms/anthropic/experimental_pass_through/messages/agentic_streaming_iterator.py``) —
   block templates and delta handlers confirm which fields Anthropic sends in
   streaming and non-streaming responses (``file_id``, ``encrypted_stdout``,
   ``retrieved_at``, ``page_age``, ``encrypted_content``, ``caller``, etc.).

The union of all three sources is conservative — any field that appears in any
known block type is included, so new block types automatically get full-field
passthrough via the fallback path.
"""

from typing import Any, Callable

#: Allowlist of fields for unknown block types. Fields not in this set are silently
#: dropped to prevent leaking upstream-internal fields to gateway clients.
#: Sourced from: (a) all fields in explicit normalizers, (b) Claude API spec
#: field lists on every ContentBlock variant, (c) litellm streaming templates.
_FALLBACK_KEYS: frozenset[str] = frozenset[str](
    {
        "id",
        "name",
        "input",
        "tool_use_id",
        "content",
        "thinking",
        "signature",
        "data",
        "text",
        "citations",
        "cache_control",
        "is_error",
        # From web_search_tool_result / web_fetch_tool_result blocks
        "encrypted_content",
        "title",
        "url",
        "page_age",
        "retrieved_at",
        # From code execution result blocks
        "stdout",
        "stderr",
        "return_code",
        "file_id",
        "encrypted_stdout",
        # From server_tool_use / tool_use / tool_result blocks
        "caller",
        # From image / document blocks
        "media_type",
        "source",
        "context",
        # Universal discriminator (always preserved)
        "type",
    }
)


def _tool_input(item: dict[str, Any]) -> dict[str, Any]:
    """
    Extract the ``input`` dict from a tool-use block, defaulting to ``{}``.

    :param item: raw tool-use or server_tool_use content block from Anthropic.
    :return: tool arguments mapping; ``{}`` when missing or not a dict.
    """
    raw = item.get("input")
    return raw if isinstance(raw, dict) else {}


def _optional_cache_control(item: dict[str, Any], block: dict[str, Any]) -> None:
    """
    Copy ``cache_control`` from the source block into the output block when set.

    :param item: upstream content block dict.
    :param block: output block being assembled (mutated in place).
    """
    cc = item.get("cache_control")
    if cc is not None:
        block["cache_control"] = cc


def _optional_caller(item: dict[str, Any], block: dict[str, Any]) -> None:
    """
    Copy ``caller`` from the source block into the output block when set.

    :param item: upstream content block dict.
    :param block: output block being assembled (mutated in place).
    """
    caller = item.get("caller")
    if caller is not None:
        block["caller"] = caller


# ---------------------------------------------------------------------------
# Per-type normalizers
# ---------------------------------------------------------------------------


def _normalize_text(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``text`` block, preserving optional citations.

    Fields kept: ``type``, ``text``, ``citations``, ``cache_control``.

    :param item: raw ``text`` content block from Anthropic.
    :return: normalized dict safe to return to API clients.
    """
    block: dict[str, Any] = {"type": "text", "text": str(item.get("text") or "")}
    cits = item.get("citations")
    if cits:
        block["citations"] = cits
    _optional_cache_control(item, block)
    return block


def _normalize_image(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``image`` block, preserving the source sub-object.

    Fields kept: ``type``, ``source``, ``cache_control``.
    The ``source`` dict itself is passed through without re-validation
    (it is validated at the request-schema level in ``ImageBlock``).

    :param item: raw ``image`` content block from Anthropic.
    :return: normalized dict with ``type``, ``source``, and optional ``cache_control``.
    """
    block: dict[str, Any] = {"type": "image"}
    src = item.get("source")
    if isinstance(src, dict):
        block["source"] = src
    _optional_cache_control(item, block)
    return block


def _normalize_document(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``document`` block.

    Fields kept: ``type``, ``source``, ``title``, ``context``, ``citations``, ``cache_control``.
    The ``source`` sub-object is passed through as-is (validated at schema level).

    :param item: raw ``document`` content block from Anthropic.
    :return: normalized dict with source, optional title, context, citations.
    """
    block: dict[str, Any] = {"type": "document"}
    src = item.get("source")
    if isinstance(src, dict):
        block["source"] = src
    title = item.get("title")
    if title is not None:
        block["title"] = title
    ctx = item.get("context")
    if ctx is not None:
        block["context"] = ctx
    cits = item.get("citations")
    if cits is not None:
        block["citations"] = cits
    _optional_cache_control(item, block)
    return block


def _normalize_tool_use_like(item: dict[str, Any], block_type: str) -> dict[str, Any]:
    """
    Build a whitelisted ``tool_use`` or ``server_tool_use`` block.

    Fields kept: ``type``, ``id``, ``name``, ``input``, ``cache_control``, ``caller``.
    ``input`` is extracted as a dict (not passed through raw) to guarantee type safety.

    :param item: raw ``tool_use`` or ``server_tool_use`` block from Anthropic.
    :param block_type: literal type string to emit (``tool_use`` or ``server_tool_use``).
    :return: normalized dict with id, name, parsed input, and optional cache_control/caller.
    """
    block: dict[str, Any] = {
        "type": block_type,
        "id": str(item.get("id") or ""),
        "name": str(item.get("name") or ""),
        "input": _tool_input(item),
    }
    _optional_cache_control(item, block)
    _optional_caller(item, block)
    return block


def _normalize_thinking(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``thinking`` block, preserving optional signature.

    Fields kept: ``type``, ``thinking``, ``signature``, ``cache_control``.
    ``signature`` is used by Anthropic to verify the integrity of the thinking content
    on retry/continuation cycles.

    :param item: raw ``thinking`` block from Anthropic.
    :return: whitelisted thinking dict for client responses.
    """
    block: dict[str, Any] = {
        "type": "thinking",
        "thinking": str(item.get("thinking") or ""),
    }
    sig = item.get("signature")
    if sig:
        block["signature"] = str(sig)
    _optional_cache_control(item, block)
    return block


def _normalize_redacted_thinking(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``redacted_thinking`` block.

    Fields kept: ``type``, ``data``, ``cache_control``.
    ``redacted_thinking`` appears when Anthropic needs to mask thinking content
    (e.g., policy violations or unsafe output redaction).

    :param item: raw ``redacted_thinking`` block from Anthropic.
    :return: minimal whitelisted representation.
    """
    block: dict[str, Any] = {
        "type": "redacted_thinking",
        "data": str(item.get("data") or ""),
    }
    _optional_cache_control(item, block)
    return block


def _normalize_tool_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``tool_result`` block, preserving nested content.

    Fields kept: ``type``, ``tool_use_id``, ``content``, ``is_error``, ``cache_control``.
    ``content`` is passed through as-is (may be a string or a list of content blocks)
    to avoid re-validation here; the schema layer handles that on request flow.

    :param item: raw ``tool_result`` block from Anthropic.
    :return: whitelisted tool result dict.
    """
    block: dict[str, Any] = {
        "type": "tool_result",
        "tool_use_id": str(item.get("tool_use_id") or ""),
    }
    if "content" in item:
        block["content"] = item["content"]
    if item.get("is_error") is True:
        block["is_error"] = True
    _optional_cache_control(item, block)
    return block


def _normalize_web_search_tool_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``web_search_tool_result`` block.

    Fields kept: ``type``, ``tool_use_id``, ``content``, ``cache_control``, ``caller``.
    ``content`` may be a list of ``web_search_result`` sub-blocks or a string error message.

    :param item: raw ``web_search_tool_result`` block from Anthropic.
    :return: whitelisted web search result dict.
    """
    block: dict[str, Any] = {
        "type": "web_search_tool_result",
        "tool_use_id": str(item.get("tool_use_id") or ""),
    }
    if "content" in item and item["content"] is not None:
        block["content"] = item["content"]
    _optional_cache_control(item, block)
    _optional_caller(item, block)
    return block


def _normalize_web_fetch_tool_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``web_fetch_tool_result`` block.

    Fields kept: ``type``, ``tool_use_id``, ``url``, ``content``, ``retrieved_at``,
    ``cache_control``, ``caller``.
    ``url`` is the source URL that was fetched; ``retrieved_at`` is an ISO 8601 timestamp.

    :param item: raw ``web_fetch_tool_result`` block from Anthropic.
    :return: whitelisted web fetch result dict.
    """
    block: dict[str, Any] = {
        "type": "web_fetch_tool_result",
        "tool_use_id": str(item.get("tool_use_id") or ""),
        "url": str(item.get("url") or ""),
    }
    if "content" in item and item["content"] is not None:
        block["content"] = item["content"]
    retrieved_at = item.get("retrieved_at")
    if retrieved_at is not None:
        block["retrieved_at"] = retrieved_at
    _optional_cache_control(item, block)
    _optional_caller(item, block)
    return block


def _normalize_search_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``search_result`` block (used as message content).

    Fields kept: ``type``, ``content``, ``source``, ``title``, ``citations``, ``cache_control``.
    ``content`` is a list of ``TextBlock``-like dicts; passed through as-is.

    :param item: raw ``search_result`` block from Anthropic.
    :return: whitelisted search result dict.
    """
    block: dict[str, Any] = {
        "type": "search_result",
        "content": item.get("content", []),
        "source": str(item.get("source") or ""),
        "title": str(item.get("title") or ""),
    }
    cits = item.get("citations")
    if cits is not None:
        block["citations"] = cits
    _optional_cache_control(item, block)
    return block


def _normalize_code_execution_output(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``code_execution_output`` block (nested inside result).

    Fields kept: ``type``, ``file_id``.
    This block represents a single output file written during code execution.

    :param item: raw ``code_execution_output`` block from Anthropic.
    :return: normalized output dict.
    """
    return {
        "type": "code_execution_output",
        "file_id": str(item.get("file_id") or ""),
    }


def _normalize_code_execution_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``code_execution_result`` block.

    Fields kept: ``type``, ``content`` (list of output blocks), ``stdout``, ``stderr``, ``return_code``.
    ``content`` is recursively normalized to ``code_execution_output`` blocks.

    :param item: raw ``code_execution_result`` block from Anthropic.
    :return: normalized code execution result dict.
    """
    outputs = item.get("content", [])
    if isinstance(outputs, list):
        outputs = [_normalize_code_execution_output(o) for o in outputs if isinstance(o, dict)]
    return {
        "type": "code_execution_result",
        "content": outputs,
        "stdout": str(item.get("stdout") or ""),
        "stderr": str(item.get("stderr") or ""),
        "return_code": int(item.get("return_code") or 0),
    }


def _normalize_encrypted_code_execution_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``encrypted_code_execution_result`` block.

    Fields kept: ``type``, ``content`` (list of output blocks), ``encrypted_stdout``,
    ``stderr``, ``return_code``.
    Used when Anthropic encrypts stdout for privacy-sensitive deployments (PFC).

    :param item: raw ``encrypted_code_execution_result`` block from Anthropic.
    :return: normalized encrypted result dict.
    """
    outputs = item.get("content", [])
    if isinstance(outputs, list):
        outputs = [_normalize_code_execution_output(o) for o in outputs if isinstance(o, dict)]
    return {
        "type": "encrypted_code_execution_result",
        "content": outputs,
        "encrypted_stdout": str(item.get("encrypted_stdout") or ""),
        "stderr": str(item.get("stderr") or ""),
        "return_code": int(item.get("return_code") or 0),
    }


def _normalize_code_execution_tool_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``code_execution_tool_result`` block.

    Fields kept: ``type``, ``tool_use_id``, ``content`` (nested result or error),
    ``cache_control``, ``caller``.
    ``content`` may be a ``code_execution_result``, ``encrypted_code_execution_result``,
    or a error sub-block; each is recursively normalized.

    :param item: raw ``code_execution_tool_result`` block from Anthropic.
    :return: whitelisted code execution tool result dict.
    """
    block: dict[str, Any] = {
        "type": "code_execution_tool_result",
        "tool_use_id": str(item.get("tool_use_id") or ""),
    }
    content = item.get("content")
    if isinstance(content, dict):
        ct = str(content.get("type") or "")
        if ct == "code_execution_result":
            block["content"] = _normalize_code_execution_result(content)
        elif ct == "encrypted_code_execution_result":
            block["content"] = _normalize_encrypted_code_execution_result(content)
        else:
            block["content"] = content
    else:
        block["content"] = content
    _optional_cache_control(item, block)
    _optional_caller(item, block)
    return block


def _normalize_bash_code_execution_output(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``bash_code_execution_output`` block (nested inside result).

    Fields kept: ``type``, ``file_id``.
    Represents a single output file written during bash code execution.

    :param item: raw ``bash_code_execution_output`` block from Anthropic.
    :return: normalized output dict.
    """
    return {
        "type": "bash_code_execution_output",
        "file_id": str(item.get("file_id") or ""),
    }


def _normalize_bash_code_execution_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``bash_code_execution_result`` block.

    Fields kept: ``type``, ``content`` (list of output blocks), ``stdout``, ``stderr``, ``return_code``.
    ``content`` is recursively normalized to ``bash_code_execution_output`` blocks.

    :param item: raw ``bash_code_execution_result`` block from Anthropic.
    :return: normalized bash result dict.
    """
    outputs = item.get("content", [])
    if isinstance(outputs, list):
        outputs = [_normalize_bash_code_execution_output(o) for o in outputs if isinstance(o, dict)]
    return {
        "type": "bash_code_execution_result",
        "content": outputs,
        "stdout": str(item.get("stdout") or ""),
        "stderr": str(item.get("stderr") or ""),
        "return_code": int(item.get("return_code") or 0),
    }


def _normalize_bash_code_execution_tool_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``bash_code_execution_tool_result`` block.

    Fields kept: ``type``, ``tool_use_id``, ``content`` (result or error),
    ``cache_control``, ``caller``.
    ``content`` may be a ``bash_code_execution_result`` or an error sub-block.

    :param item: raw ``bash_code_execution_tool_result`` block from Anthropic.
    :return: whitelisted bash code execution tool result dict.
    """
    block: dict[str, Any] = {
        "type": "bash_code_execution_tool_result",
        "tool_use_id": str(item.get("tool_use_id") or ""),
    }
    content = item.get("content")
    if isinstance(content, dict):
        ct = str(content.get("type") or "")
        if ct == "bash_code_execution_result":
            block["content"] = _normalize_bash_code_execution_result(content)
        else:
            block["content"] = content
    else:
        block["content"] = content
    _optional_cache_control(item, block)
    _optional_caller(item, block)
    return block


def _normalize_tool_search_tool_result(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``tool_search_tool_result`` block.

    Fields kept: ``type``, ``tool_use_id``, ``content``, ``cache_control``, ``caller``.
    ``content`` may be a string or a list of content blocks.

    :param item: raw ``tool_search_tool_result`` block from Anthropic.
    :return: whitelisted tool search result dict.
    """
    block: dict[str, Any] = {
        "type": "tool_search_tool_result",
        "tool_use_id": str(item.get("tool_use_id") or ""),
    }
    if "content" in item:
        block["content"] = item["content"]
    _optional_cache_control(item, block)
    _optional_caller(item, block)
    return block


def _normalize_container_upload(item: dict[str, Any]) -> dict[str, Any]:
    """
    Build a whitelisted ``container_upload`` block (batch / processing workflows).

    Fields kept: ``type``, ``id``, ``name``, ``content``, ``cache_control``.
    Used by Anthropic internally for multi-container job submissions.

    :param item: raw ``container_upload`` block from Anthropic.
    :return: whitelisted container upload dict.
    """
    block: dict[str, Any] = {
        "type": "container_upload",
        "id": str(item.get("id") or ""),
    }
    name = item.get("name")
    if name is not None:
        block["name"] = name
    content = item.get("content")
    if content is not None:
        block["content"] = content
    _optional_cache_control(item, block)
    return block


def _normalize_fallback(item: dict[str, Any], block_type: str) -> dict[str, Any]:
    """
    Build a best-effort normalized block for unknown upstream block types.

    Only fields present in ``_FALLBACK_KEYS`` are copied; all others are silently
    dropped. This prevents upstream-internal fields from leaking to gateway clients
    while still preserving forward-compatibility when Anthropic adds new block types.

    :param item: arbitrary content block dict from Anthropic.
    :param block_type: ``type`` string extracted from the item (used when item has no ``type`` key).
    :return: safe subset of the input dict containing only allowlisted fields.
    """
    block: dict[str, Any] = {"type": block_type}
    for key in _FALLBACK_KEYS:
        if key not in item:
            continue
        val = item[key]
        if val is None:
            continue
        if key == "input" and not isinstance(val, dict):
            continue
        block[key] = val
    return block


#: Registry mapping upstream ``type`` strings to their normalizer functions.
_NORMALIZERS: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
    "text": _normalize_text,
    "image": _normalize_image,
    "document": _normalize_document,
    "tool_use": lambda i: _normalize_tool_use_like(i, "tool_use"),
    "server_tool_use": lambda i: _normalize_tool_use_like(i, "server_tool_use"),
    "thinking": _normalize_thinking,
    "redacted_thinking": _normalize_redacted_thinking,
    "tool_result": _normalize_tool_result,
    "web_search_tool_result": _normalize_web_search_tool_result,
    "web_fetch_tool_result": _normalize_web_fetch_tool_result,
    "search_result": _normalize_search_result,
    "code_execution_tool_result": _normalize_code_execution_tool_result,
    "bash_code_execution_tool_result": _normalize_bash_code_execution_tool_result,
    "tool_search_tool_result": _normalize_tool_search_tool_result,
    "container_upload": _normalize_container_upload,
}


def normalize_anthropic_content_blocks(
    content: list[dict[str, Any]] | list[object],
) -> list[dict[str, Any]]:
    """
    Normalize a list of Anthropic content blocks, returning only whitelisted fields per block type.

    Each block is processed by its type-specific normalizer (see ``_NORMALIZERS``).
    Blocks with an unknown ``type`` are handled by :func:`_normalize_fallback`, which
    copies only fields in ``_FALLBACK_KEYS`` to prevent leaking upstream-internal keys.

    :param content: list of raw content block dicts from an Anthropic API response.
        Non-dict items are silently skipped.
    :return: new list of normalized block dicts, each containing only declared fields.
    """
    out: list[dict[str, Any]] = []
    for item in content:
        if not isinstance(item, dict):
            continue
        block_type = str(item.get("type") or "")
        if not block_type:
            continue
        normalizer = _NORMALIZERS.get(block_type)
        if normalizer is not None:
            out.append(normalizer(item))
        else:
            out.append(_normalize_fallback(item, block_type))
    return out
