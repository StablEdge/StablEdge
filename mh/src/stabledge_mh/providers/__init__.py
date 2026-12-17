"""Provider adapter root package (LLM / image / video three-domain layout).

Every provider subdomain lives under one of three domain folders:

- ``app/providers/llm/<provider>/``   — text adapters (chat completions,
  responses, messages, file uploads).
- ``app/providers/image/<provider>/`` — image generation / image edit /
  vision adapters.
- ``app/providers/video/`` — reserved for future video provider
  adapters; no subdomain ships in this round.

Cross-domain imports (e.g. ``app.providers.llm.openai`` reaching into
``app.providers.image.azure_openai``) are forbidden.

This root package re-exports the small set of base ``Protocol`` shapes
declared in :mod:`app.providers.base` so callers can write
``from app.providers import BaseImageGenerationAdapter`` without
binding to a specific subdomain. The Protocols themselves are domain-
neutral; concrete adapters live in subdomain packages.
"""

from stabledge_mh.providers.base import (
    BaseFilesAdapter,
    BaseImageGenerationAdapter,
    BaseMessagesAdapter,
    BaseResponsesAdapter,
    BaseTextAdapter,
    BaseVisionAdapter,
)

__all__ = [
    "BaseFilesAdapter",
    "BaseImageGenerationAdapter",
    "BaseMessagesAdapter",
    "BaseResponsesAdapter",
    "BaseTextAdapter",
    "BaseVisionAdapter",
]
