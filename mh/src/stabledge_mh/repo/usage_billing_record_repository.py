from decimal import Decimal
from typing import Any, Mapping, Protocol


class UsageBillingRecordRepository(Protocol):
    """
    LLM-domain (chat completions / responses / messages) text usage ledger.

    Persists to ``llm_text_usage``. The image domain uses ``multimedia_usage``.

    After migration 021 the ledger keeps two parallel accounting sides:

    * **Cost side** (``amount`` / ``currency``): provider-actual tokens
      priced against ``model_config.cost_token_pricing``. Internal
      accounting only — NOT exposed to API callers.
    * **User side** (``user_amount`` / ``user_currency`` / ``user_usage``):
      multiplied tokens priced against the ``pricing`` table and scaled
      by the per-model strategy. This is the surface ``/v1/messages``
      returns to API callers; the JSONB ``user_usage`` mirrors the
      response-side projection 1:1.
    """

    async def create_record(
        self,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        model_uuid: str | None,
        raw_usage: Mapping[str, Any],
        provider_model: str | None = None,
        *,
        pricing_uuid: str | None = None,
        currency: str | None = None,
        amount: Decimal | None = None,
        user_usage: Mapping[str, Any] | None = None,
        user_amount: Decimal | None = None,
        user_currency: str | None = None,
        extra_config: Mapping[str, Any] | None = None,
        allow_missing_model_uuid: bool = False,
    ) -> None:
        """
        Persist one successful LLM text call.

        ``raw_usage`` is the provider-shaped dict; the five denormalised
        token columns are derived in the repository from it (and always
        carry the **actual** provider counts, NOT multiplied).

        Billing columns are split into two parallel sides:

        * ``amount`` / ``currency``: cost-side ledger
          (``model_config.cost_token_pricing``-derived). ``None`` for
          models without configured cost pricing.
        * ``user_usage`` / ``user_amount`` / ``user_currency``: user-side
          ledger (``pricing``-derived and strategy-scaled). ``user_usage``
          defaults to the persisted column default (``{}``) when the
          caller passes ``None``.

        ``pricing_uuid`` continues to reference the user-side pricing
        rule. ``extra_config`` carries the immutable billing snapshot
        and any caller metadata; repository code does not reinterpret it.
        """

        ...
