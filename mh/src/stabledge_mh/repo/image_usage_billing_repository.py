from typing import Any, Mapping, Protocol, cast

from stabledge_mh.domain.enums.feature_type_enum import FeatureTypeEnum
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.image_generation_result import ImagePricing, ImageUsage
from stabledge_mh.domain.models.image_pricing_lock import ImagePricingLock


def require_billing_identity_fields(
    *,
    user_uuid: str | None,
    company_uuid: str | None,
    caller_service: str | None,
) -> BillingIdentity:
    """Validate and canonicalise the caller identity at the repo boundary.

    P1.5 makes caller identity mandatory for every billed image audit
    row. The application command already carries a required
    :class:`BillingIdentity` value object, but the repository interface
    is still a boundary that tests, scripts, or future non-HTTP workers
    may call directly. This helper is the single re-entry point both
    backends use to:

    * **reject** any call that omits an identity field (``None``), uses
      an empty / whitespace-only string, supplies a non-UUID, or sneaks
      ASCII control characters into ``caller_service``, and
    * **canonicalise** what they did supply (lower-case hyphenated UUID
      strings, ``strip()``-ed caller service) so the persisted audit
      row / log line never depends on caller formatting.

    Implementation note: validation is delegated verbatim to
    :class:`BillingIdentity` (via its ``__post_init__`` which calls
    :func:`parse_caller_uuid` / :func:`parse_caller_service`), so there
    is exactly one place defining "what counts as a valid identity".
    The ``cast(str, ...)`` calls below are the explicit
    ``Optional[str] -> str`` hand-off: ``BillingIdentity`` declares the
    fields as ``str`` because *after* construction the invariant holds,
    but the runtime ``__post_init__`` is what enforces that contract,
    so passing ``None`` here surfaces as the same HTTP-400
    ``VALIDATION_ERROR`` the FastAPI dependency would emit.
    """
    return BillingIdentity(
        user_uuid=cast(str, user_uuid),
        company_uuid=cast(str, company_uuid),
        caller_service=cast(str, caller_service),
    )


class ImageUsageBillingRepository(Protocol):
    """Repository protocol for image-domain usage records.

    Logging mode: backed by ``LoggingOnlyImageUsageBillingRepository``
    (writes structured logs only, no PG).

    SQL mode: backed by a SqlAlchemy implementation that lands
    rows in either the text usage table (after a column
    extension for ``feature_type`` / ``image_usage_metric``) or directly in
    the shared token usage table depending on the SQL convergence
    decision; the call sites do not change because the protocol is stable.

    The image domain deliberately ships its own repository (not a method on
    the existing token-shaped ``UsageBillingRecordRepository``) so that the
    image stack can stay independent from text PG schema changes.
    """

    async def create_image_record(
        self,
        *,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        model_uuid: str | None,
        provider_model: str,
        usage: ImageUsage,
        user_uuid: str | None = None,
        company_uuid: str | None = None,
        caller_service: str | None = None,
        feature_type: FeatureTypeEnum = FeatureTypeEnum.IMAGE_GENERATION,
        task_id: str | None = None,
        pricing_lock: ImagePricingLock | None = None,
    ) -> ImagePricing | None:
        """
        Persist (or hook) one image-domain usage record after a successful
        provider call.

        :param trace_id: distributed trace identifier.
        :param request_id: per-request identifier.
        :param provider: provider string from the adapter result.
        :param model_id: client-supplied model slug.
        :param model_uuid: registry UUID; ``None`` without PG.
        :param provider_model: upstream model name for auditing.
        :param usage: image-domain usage metric (n_images, aspect_ratio,
            size, quality, optional token counters).
        :param user_uuid: P1.5 caller end-user UUID parsed from the
            ``X-User-UUID`` HTTP header (canonical UUID string).
            **Mandatory** for every billed call (both HTTP and any
            future non-HTTP entry point); implementations must call
            :func:`require_billing_identity_fields` at the boundary so
            ``None`` / blank / malformed values raise
            :class:`ValidationException` instead of producing an audit
            row with empty identity. The ``str | None`` annotation is
            retained only because Python defaults are required for
            keyword-only parameters across the existing call sites; it
            is **not** an opt-out signal.
        :param company_uuid: P1.5 caller tenant / company UUID parsed
            from the ``X-Company-UUID`` HTTP header. Same mandatory
            contract as ``user_uuid``.
        :param caller_service: P1.5 upstream service identifier parsed
            from the ``X-Caller-Service`` HTTP header (trimmed,
            length-validated, ASCII-control-rejected). Same mandatory
            contract as ``user_uuid``.
        :param feature_type: classification bucket for billing analytics.
        :param task_id: async image job id. When set the write is
            idempotent on ``(domain='image', task_id)``: a redelivered
            job returns the already persisted pricing instead of
            inserting a second row.
        :param pricing_lock: pricing lock captured at async submission;
            forwarded to the calculator so completion bills with the
            locked rule. ``None`` for sync calls and legacy jobs.
        :return: minimal pricing summary (major-unit side) that the
            application service relays back to the API layer so the
            caller can record its own consumption. ``None`` when the
            implementation did not compute a snapshot (logging-only
            backend or calculator not wired); ``multimedia_usage``
            remains the authoritative audit ledger inside the hub.
        """
        ...

    async def create_failure_record(
        self,
        *,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        provider_model: str | None,
        endpoint_kind: str,
        error_code: str,
        error_message: str,
        attempt_no: int = 1,
        request_params: Mapping[str, Any] | None = None,
        user_uuid: str | None = None,
        company_uuid: str | None = None,
        caller_service: str | None = None,
        http_status_code: int | None = None,
        duration_ms: int | None = None,
    ) -> None:
        """
        Persist (or hook) one image-domain failure record. The default
        contract is "best-effort": implementations that cannot persist
        failures (e.g. logging-only) MUST return without raising.

        :param endpoint_kind: ``image_generation`` / ``image_edit`` /
            etc.; used to classify the failure for analytics.
        :param error_code: hub error-code enum value
            (``PROVIDER_AUTH_FAILED`` / ``PROVIDER_CALL_FAILED`` / ...).
        :param error_message: short descriptive message; loggers /
            analytics treat this as observable but not user-facing.
        :param attempt_no: 1-based retry attempt index when the
            failure stems from a key-failover loop.
        :param request_params: optional request parameter snapshot for
            forensic queries.
        :param user_uuid: P1.5 caller end-user UUID; same **mandatory**
            contract as in :meth:`create_image_record` -- implementations
            MUST guard the boundary via
            :func:`require_billing_identity_fields` so failure audits
            never carry blank identity.
        :param company_uuid: P1.5 caller tenant UUID; same mandatory
            contract as ``user_uuid``.
        :param caller_service: P1.5 upstream service identifier; same
            mandatory contract as ``user_uuid``.
        """
        ...
