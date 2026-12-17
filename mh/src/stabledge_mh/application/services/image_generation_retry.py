"""Retry / outcome mapping helpers for image generation.

The main application service runs a credential failover loop:
non-retryable errors short-circuit, retryable errors move to the next
credential, and a fully-exhausted loop surfaces the last retryable
error. The :class:`ProviderException` mapping (public message + error
code + upstream context) needs to stay consistent across every error
exit so callers see one vendor-neutral envelope.

This module owns the public message catalogue; the credential loop
stays inline in the orchestrator so the per-attempt audit log + OSS
persist + billing write happen in the same scope (extracting the loop
would require threading the success callback through another seam
without a readability win).
"""

from __future__ import annotations

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum


def public_provider_error_message(code: ErrorCodeEnum) -> str:
    """Return a stable, vendor-neutral message for image provider failures.

    Provider adapters keep detailed upstream context in their exception
    message so logs / traces can diagnose real vendor failures, but the
    HTTP response must not echo provider names, deployment names,
    object keys, request ids, or raw SDK exception strings. The
    application service is the final boundary before
    :class:`ProviderException` is mapped to an API response, so it
    canonicalises every provider-originated code here.
    """
    messages = {
        ErrorCodeEnum.PROVIDER_AUTH_FAILED: (
            "image provider authentication failed; contact the operator"
        ),
        ErrorCodeEnum.MODEL_NOT_AVAILABLE: ("requested image model is not available"),
        ErrorCodeEnum.PROVIDER_RATE_LIMITED: (
            "image provider is temporarily rate-limited; please retry later"
        ),
        ErrorCodeEnum.IMAGE_CONTENT_FILTERED: (
            "image request or result was rejected by content safety filters"
        ),
        ErrorCodeEnum.VALIDATION_ERROR: ("image provider rejected the request parameters"),
        ErrorCodeEnum.REFERENCE_IMAGE_FETCH_FAILED: ("reference image could not be fetched"),
        ErrorCodeEnum.IMAGE_OUTPUT_EMPTY: ("image provider returned an empty response"),
        ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED: ("image provider returned a malformed response"),
        ErrorCodeEnum.PROVIDER_CALL_FAILED: ("image provider call failed; please retry"),
        ErrorCodeEnum.PROVIDER_TIMEOUT: (
            "upstream image provider timed out; the request may have been processed"
        ),
        ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE: (
            "image provider returned an incomplete response"
        ),
    }
    return messages.get(code, "image provider request failed; please retry")


__all__ = ["public_provider_error_message"]
