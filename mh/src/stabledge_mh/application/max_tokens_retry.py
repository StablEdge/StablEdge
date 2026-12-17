"""``max_tokens`` that the upstream accepts: retry, learned limits, input estimate (P-040b).

The gateway may send a value the upstream will not take: the caller's own
number, a stale capability-table entry or the half-window fallback of a
messages-class protocol (windows near 1M against output limits of 64K-384K make
that the common case). Instead of failing the request, ``/v1/messages``
(stream included) retries **once on the same key** with a value read from the
upstream's own error text:

* the upstream states its output limit (``... at most N``, ``A > N, which is
  the maximum``, ``range [1, N]``): retry with ``N`` and remember it for the
  model (:class:`LearnedOutputLimits`), so later calls send it directly;
* the upstream states the arithmetic "input + max_tokens > context"
  (``A + B > C``, ``(B > C - A)``, ``C tokens ... (A in the messages, B in the
  completion)``): retry with ``C - A`` when that is still positive;
* the upstream names the field as too large without a number: retry with half
  the value that was sent.

A rejected retry returns its error as usual; there is no second retry.
Recognition uses protocol wording only (field names, comparison phrases); it
never names a vendor or a model. Statuses other than 400 / 422 / unknown never
match, and gateway-decided timeouts / quota failures are never retried. A
response cut short by the cap (``stop_reason=max_tokens`` and the like) is a
normal result, not a failure, and never comes here.
"""

from __future__ import annotations

import re
import threading
from collections import OrderedDict, deque
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from enum import Enum
from math import ceil
from typing import Any, Final, Generic, TypeVar

from stabledge_mh.config.pricing_policy_constants import CONTEXT_ESTIMATE_CHARS_PER_TOKEN
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.providers.llm.context_length_policy import failure_status, failure_texts

_T = TypeVar("_T")

_RETRY_STATUSES: frozenset[int] = frozenset({400, 422})
_NEVER_RETRY_CODES: frozenset[str] = frozenset(
    {
        ErrorCodeEnum.PROVIDER_TIMEOUT.value,
        ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value,
    }
)
_HALVING_DIVISOR: Final[int] = 2
_NUMBER = r"(\d[\d,]*)"
_FLAGS = re.IGNORECASE | re.DOTALL
# Output-limit field names of the supported wire protocols, also written as words
# ("max tokens", "max-output-tokens").
_FIELD = r"max[ _-]?(?:completion[ _-]?|output[ _-]?|new[ _-]?)?tokens"
_FIELD_RE = re.compile(_FIELD, re.IGNORECASE)
# "input + output > context", stated in three common shapes: (context, input) groups.
_COMPLETION_SPLIT_RE = re.compile(
    rf"maximum context length is {_NUMBER} tokens.*?\({_NUMBER} in the messages,"
    rf"\s*{_NUMBER} in the completion",
    _FLAGS,
)
_PAREN_DIFF_RE = re.compile(rf"\(\s*{_NUMBER}\s*>\s*{_NUMBER}\s*-\s*{_NUMBER}\s*\)", _FLAGS)
_SUM_RE = re.compile(rf"{_NUMBER}\s*\+\s*{_NUMBER}\s*>\s*{_NUMBER}", _FLAGS)
# Output limit stated directly (only read when the text names the field).
_LIMIT_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(rf"{_NUMBER}\s*>\s*{_NUMBER}\s*,?\s*which is the maximum", _FLAGS),
    re.compile(
        r"(?:at most|less than or equal to|<=|no more than|not exceed|up to|"
        r"maximum (?:value |allowed )?(?:is|of))\s*:?\s*" + _NUMBER,
        _FLAGS,
    ),
    re.compile(rf"\[\s*\d[\d,]*\s*,\s*{_NUMBER}\s*[\])]", _FLAGS),
    # "does not support max tokens > 262144": the bound right after the field.
    re.compile(rf"{_FIELD}`?'?\"?\s*>\s*{_NUMBER}", _FLAGS),
)
_LIMIT_GROUP: tuple[int, ...] = (2, 1, 1, 1)
# "The field is too large" without a number.
_TOO_LARGE_RE = re.compile(
    r"maximum|at most|too large|too big|too high|exceed|greater than|larger than|"
    r"more than|less than|out of range|over the limit|<=|>",
    re.IGNORECASE,
)
# Request keys whose string values are binary payloads (base64), not text.
_BINARY_KEYS: frozenset[str] = frozenset({"data"})
_DATA_URL_PREFIX: Final[str] = "data:"
# Models whose learned limit is kept (oldest dropped first).
_LEARNED_LIMIT_CAPACITY: Final[int] = 1024


class MaxTokensRetryReason(str, Enum):
    """Why the retry value was chosen (log field)."""

    UPSTREAM_LIMIT = "upstream_limit"
    CONTEXT_REMAINING = "context_remaining"
    HALVED = "halved"


@dataclass(frozen=True, slots=True)
class MaxTokensRetry:
    """Value for the single retry.

    :ivar max_tokens: value to send.
    :ivar reason: how the value was found; only ``UPSTREAM_LIMIT`` is a limit
        of the model (the others depend on this request).
    """

    max_tokens: int
    reason: MaxTokensRetryReason


def max_tokens_retry(exc: BaseException, *, sent: int | None) -> MaxTokensRetry | None:
    """The retry for a provider failure, or ``None`` when it is not a ``max_tokens`` rejection.

    :param exc: failure raised by an adapter (any exception type).
    :param sent: ``max_tokens`` the failed attempt sent upstream (``None``
        when the protocol left the field out: nothing to lower).
    """
    if sent is None or sent <= 0:
        return None
    if str(getattr(exc, "code", "")) in _NEVER_RETRY_CODES:
        return None
    status = failure_status(exc)
    if status is not None and status not in _RETRY_STATUSES:
        return None
    texts = failure_texts(exc)
    remaining = _context_remaining(texts)
    if remaining is not None:
        return _lowered(remaining, sent, MaxTokensRetryReason.CONTEXT_REMAINING)
    field_texts = [text for text in texts if _FIELD_RE.search(text)]
    limit = _stated_limit(field_texts)
    if limit is not None:
        return _lowered(limit, sent, MaxTokensRetryReason.UPSTREAM_LIMIT)
    if any(_TOO_LARGE_RE.search(text) for text in field_texts):
        return _lowered(sent // _HALVING_DIVISOR, sent, MaxTokensRetryReason.HALVED)
    return None


class LearnedOutputLimits:
    """Output limits upstreams stated for a model, kept in this process.

    Filled by a retry with :attr:`MaxTokensRetryReason.UPSTREAM_LIMIT`; read
    when the next request for the same model is built, so it is sent within the
    limit from the start. Process-local and bounded; a restart forgets them.
    """

    def __init__(self, capacity: int = _LEARNED_LIMIT_CAPACITY) -> None:
        self._capacity = capacity
        self._limits: OrderedDict[str, int] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, model_id: str) -> int | None:
        with self._lock:
            return self._limits.get(model_id)

    def remember(self, model_id: str, limit: int) -> None:
        if limit <= 0:
            return
        with self._lock:
            self._limits[model_id] = limit
            self._limits.move_to_end(model_id)
            while len(self._limits) > self._capacity:
                self._limits.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._limits.clear()


LEARNED_OUTPUT_LIMITS: Final[LearnedOutputLimits] = LearnedOutputLimits()


def within_learned_limit(model_id: str, value: int | None) -> int | None:
    """``value`` lowered to the limit an upstream stated for the model earlier.

    For protocols where the field is optional: ``None`` stays ``None`` (nothing
    is sent, nothing is invented).

    :param model_id: gateway model id.
    :param value: output-token value about to be sent.
    :return: the value to send.
    """
    learned = LEARNED_OUTPUT_LIMITS.get(model_id)
    if value is None or learned is None or value <= learned:
        return value
    return learned


def model_max_tokens_retry(
    exc: BaseException, *, sent: int | None, model_id: str
) -> MaxTokensRetry | None:
    """:func:`max_tokens_retry`, remembering a limit the upstream stated for the model.

    :param exc: failure raised by an adapter.
    :param sent: output-token value the failed attempt sent (``None``: nothing to lower).
    :param model_id: gateway model id the limit is remembered for.
    :return: the single retry, or ``None`` when the failure is not a rejection of the value.
    """
    retry = max_tokens_retry(exc, sent=sent)
    if retry is not None and retry.reason is MaxTokensRetryReason.UPSTREAM_LIMIT:
        LEARNED_OUTPUT_LIMITS.remember(model_id, retry.max_tokens)
    return retry


def estimate_input_tokens(*parts: Any) -> int | None:
    """Text tokens of the request parts (system, messages, tools); ``None`` when empty.

    Counts characters of string values only and skips binary payloads (base64
    ``data`` fields, ``data:`` URLs), so the estimate stays at or below the real
    count for text and never balloons on images: a clip based on it lowers
    ``max_tokens`` too little rather than too much.
    """
    chars = sum(_text_chars(part) for part in parts)
    if chars <= 0:
        return None
    return ceil(chars / CONTEXT_ESTIMATE_CHARS_PER_TOKEN)


class KeyAttemptQueue(Generic[_T]):
    """Credentials in failover order; :meth:`repeat_current` re-queues the one just yielded."""

    def __init__(self, items: Iterable[_T]) -> None:
        self._pending: deque[_T] = deque(items)
        self._current: _T | None = None

    def __iter__(self) -> Iterator[_T]:
        while self._pending:
            self._current = self._pending.popleft()
            yield self._current

    def repeat_current(self) -> None:
        """Try the current credential once more, before the remaining ones."""
        if self._current is not None:
            self._pending.appendleft(self._current)


def _text_chars(value: Any) -> int:
    if isinstance(value, str):
        return 0 if value.startswith(_DATA_URL_PREFIX) else len(value)
    if isinstance(value, dict):
        return sum(
            _text_chars(item)
            for key, item in value.items()
            if not (key in _BINARY_KEYS and isinstance(item, str))
        )
    if isinstance(value, (list, tuple)):
        return sum(_text_chars(item) for item in value)
    return 0


def _lowered(value: int, sent: int, reason: MaxTokensRetryReason) -> MaxTokensRetry | None:
    """A retry with ``value`` only when it is positive and below what was sent."""
    if value <= 0 or value >= sent:
        return None
    return MaxTokensRetry(value, reason)


def _context_remaining(texts: list[str]) -> int | None:
    """``context - input`` when a text states "input + output > context"."""
    for text in texts:
        found = _COMPLETION_SPLIT_RE.search(text)
        if found:
            return _number(found.group(1)) - _number(found.group(2))
        if not _FIELD_RE.search(text):
            continue
        found = _PAREN_DIFF_RE.search(text)
        if found:
            return _number(found.group(2)) - _number(found.group(3))
        found = _SUM_RE.search(text)
        if found:
            return _number(found.group(3)) - _number(found.group(1))
    return None


def _stated_limit(texts: list[str]) -> int | None:
    for text in texts:
        for pattern, group in zip(_LIMIT_PATTERNS, _LIMIT_GROUP, strict=True):
            found = pattern.search(text)
            if found:
                return _number(found.group(group))
    return None


def _number(raw: str) -> int:
    return int(raw.replace(",", ""))


__all__ = [
    "LEARNED_OUTPUT_LIMITS",
    "KeyAttemptQueue",
    "LearnedOutputLimits",
    "MaxTokensRetry",
    "MaxTokensRetryReason",
    "estimate_input_tokens",
    "max_tokens_retry",
    "model_max_tokens_retry",
    "within_learned_limit",
]
