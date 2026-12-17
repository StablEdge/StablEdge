"""Caller identity of a task request: value object + pure validators.

The domain type the image / video / speech pipelines carry with every
task. It does NOT depend on FastAPI / HTTP, so application services,
projection helpers and workers share one shape.

* :class:`BillingIdentity` -- frozen dataclass carrying the
  pre-validated UUID pair plus the canonical service string.
* Pure validators -- :func:`parse_caller_uuid` /
  :func:`parse_caller_service` and
  :func:`build_billing_identity_from_headers`. Each raises
  :class:`ValidationException` (HTTP 400 ``VALIDATION_ERROR``) on
  missing / malformed input so the failure surface is uniform.

How a request obtains its identity is the composition root's business
(:mod:`app.api.dependencies.request_identity`).
"""

from __future__ import annotations

import uuid as _uuid
from dataclasses import dataclass
from http import HTTPStatus
from typing import cast

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

BILLING_IDENTITY_USER_UUID_HEADER = "X-User-UUID"
BILLING_IDENTITY_COMPANY_UUID_HEADER = "X-Company-UUID"
BILLING_IDENTITY_CALLER_SERVICE_HEADER = "X-Caller-Service"
BILLING_IDENTITY_CALLER_SERVICE_MAX_LENGTH = 100

BILLING_IDENTITY_HEADER_NAMES: tuple[str, str, str] = (
    BILLING_IDENTITY_USER_UUID_HEADER,
    BILLING_IDENTITY_COMPANY_UUID_HEADER,
    BILLING_IDENTITY_CALLER_SERVICE_HEADER,
)


@dataclass(frozen=True, slots=True)
class BillingIdentity:
    """Caller identity triple carried by every task.

    All three fields are mandatory; the class is **self-validating**
    via :meth:`__post_init__`, which delegates to
    :func:`parse_caller_uuid` / :func:`parse_caller_service`. Once an
    instance exists, the following invariants are guaranteed:

    * ``user_uuid`` and ``company_uuid`` are stringified canonical
      :class:`uuid.UUID` values (lower-case, hyphenated).
    * ``caller_service`` is non-empty, ``str.strip()``-applied, free
      of ASCII control characters, and
      ``len() <= BILLING_IDENTITY_CALLER_SERVICE_MAX_LENGTH``.

    The class is frozen + slotted so the application layer cannot
    accidentally mutate the parsed identity mid-request. Validation
    lives on the value object itself so no caller can fabricate a
    half-formed identity.
    """

    user_uuid: str
    company_uuid: str
    caller_service: str

    def __post_init__(self) -> None:
        """Self-validate and canonicalise direct construction.

        ``ImageGenerationCreateCommand`` requires this value object, so
        future non-HTTP callers may reasonably construct it directly.
        Keep the invariant inside the value object itself instead of
        relying on every caller to remember the factory function.
        """
        object.__setattr__(
            self,
            "user_uuid",
            parse_caller_uuid(
                header_name=BILLING_IDENTITY_USER_UUID_HEADER,
                raw=self.user_uuid,
            ),
        )
        object.__setattr__(
            self,
            "company_uuid",
            parse_caller_uuid(
                header_name=BILLING_IDENTITY_COMPANY_UUID_HEADER,
                raw=self.company_uuid,
            ),
        )
        object.__setattr__(
            self,
            "caller_service",
            parse_caller_service(raw=self.caller_service),
        )


def _validation_error(reason: str) -> ValidationException:
    """Wrap a header-validation reason into a 400 ``VALIDATION_ERROR``.

    All identity validation failures go through this helper so the
    error code / status / message structure stays uniform. The
    ``reason`` string interpolates the header **constant** at the
    call site, never a bare literal.
    """
    return ValidationException(
        message=reason,
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=HTTPStatus.BAD_REQUEST,
    )


def parse_caller_uuid(*, header_name: str, raw: str | None) -> str:
    """Validate a required UUID header and return its canonical form.

    Returns the stringified canonical UUID (lower-case, hyphenated)
    on success; raises :class:`ValidationException` with HTTP 400 on
    missing or malformed input.

    Malformed UUIDs are a request-level error, not a silent ``None``
    fallback.

    Non-``str`` inputs (e.g. an integer or :class:`uuid.UUID` instance
    passed by a script that bypassed the FastAPI dependency) are also
    rejected as ``invalid UUID``: the value-object boundary owes
    callers a single, predictable failure mode (HTTP 400
    ``VALIDATION_ERROR``), not a stray ``AttributeError`` /
    ``TypeError`` leaking from ``str.strip``.
    """
    if raw is None:
        raise _validation_error(f"missing required header: {header_name}")
    if not isinstance(raw, str):
        raise _validation_error(f"invalid UUID in header {header_name}")
    stripped = raw.strip()
    if not stripped:
        raise _validation_error(f"missing required header: {header_name}")
    try:
        parsed = _uuid.UUID(stripped)
    except (ValueError, AttributeError, TypeError) as exc:
        raise _validation_error(f"invalid UUID in header {header_name}") from exc
    return str(parsed)


def parse_caller_service(*, raw: str | None) -> str:
    """Validate ``X-Caller-Service`` and return its canonical form.

    Contract:

    * Required.
    * ``strip()`` is applied; the trimmed value is what we persist /
      log so trailing whitespace never reaches the usage records.
    * Empty after trim is rejected.
    * **ASCII control characters are rejected.** Even after
      ``strip()`` removes leading / trailing whitespace, an interior
      ``\\n`` / ``\\t`` / ``\\x00`` would still break grep-based log
      parsing, multi-line log shippers, and alert rules that read
      the trailing audit column. Rejecting them at the entry
      boundary keeps the audit / log surface uniform without needing
      provider-specific sanitising downstream.
    * Length must satisfy
      ``len(stripped) <= BILLING_IDENTITY_CALLER_SERVICE_MAX_LENGTH``
      (matches DB column ``VARCHAR(100)``).

    Character-set restrictions beyond "no control characters" are
    intentionally NOT enforced here so that adopting services can
    register their own service identifier without coordinating a
    model-hub release. A future caller-service registry can tighten
    the constraint without re-issuing headers.
    """
    if raw is None:
        raise _validation_error(
            f"missing required header: {BILLING_IDENTITY_CALLER_SERVICE_HEADER}"
        )
    # Mirror :func:`parse_caller_uuid`: keep the failure mode uniform
    # (HTTP 400 ``VALIDATION_ERROR``) for non-``str`` inputs that may
    # arrive via direct ``BillingIdentity(...)`` construction by
    # non-HTTP callers / fixtures.
    if not isinstance(raw, str):
        raise _validation_error(f"header {BILLING_IDENTITY_CALLER_SERVICE_HEADER} must be a string")
    trimmed = raw.strip()
    if not trimmed:
        raise _validation_error(
            f"missing required header: {BILLING_IDENTITY_CALLER_SERVICE_HEADER}"
        )
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in trimmed):
        raise _validation_error(
            f"header {BILLING_IDENTITY_CALLER_SERVICE_HEADER} must not "
            "contain ASCII control characters"
        )
    if len(trimmed) > BILLING_IDENTITY_CALLER_SERVICE_MAX_LENGTH:
        raise _validation_error(
            (
                f"header {BILLING_IDENTITY_CALLER_SERVICE_HEADER} exceeds "
                f"maximum length of "
                f"{BILLING_IDENTITY_CALLER_SERVICE_MAX_LENGTH} characters"
            )
        )
    return trimmed


def build_billing_identity_from_headers(
    *,
    user_uuid: str | None,
    company_uuid: str | None,
    caller_service: str | None,
) -> BillingIdentity:
    """Validate the raw header triple and build a :class:`BillingIdentity`.

    Pure / framework-agnostic entry point: every transport shares this
    single validation entry so the rules stay in one place.

    Validation is delegated to :meth:`BillingIdentity.__post_init__`
    (which in turn calls :func:`parse_caller_uuid` /
    :func:`parse_caller_service`). The ``cast`` calls below are the
    explicit ``Optional[str] -> str`` hand-off: the value-object
    constructor declares ``str`` because *after* construction the
    invariant holds; ``None`` arriving here surfaces as the same
    HTTP-400 ``VALIDATION_ERROR`` via ``parse_caller_uuid``.
    """
    return BillingIdentity(
        user_uuid=cast(str, user_uuid),
        company_uuid=cast(str, company_uuid),
        caller_service=cast(str, caller_service),
    )


__all__ = [
    "BILLING_IDENTITY_CALLER_SERVICE_HEADER",
    "BILLING_IDENTITY_CALLER_SERVICE_MAX_LENGTH",
    "BILLING_IDENTITY_COMPANY_UUID_HEADER",
    "BILLING_IDENTITY_HEADER_NAMES",
    "BILLING_IDENTITY_USER_UUID_HEADER",
    "BillingIdentity",
    "build_billing_identity_from_headers",
    "parse_caller_service",
    "parse_caller_uuid",
]
