"""Azure OpenAI image-domain provider subdomain.

This subdomain hosts the hub-side adapter for Azure OpenAI's GPT-image
deployment family. The vendor surface (deployment-driven URLs, base64-only
b64_json responses, content-filter / deployment-not-found / rate-limit
upstream codes) is migrated from ``azure_openai_backend``. The hub
exposes the unified ``ImageGenerationRequest`` /
``ImageGenerationResponse`` schema; this package translates between
hub domain models and Azure REST shapes without leaking vendor
identifiers into the public contract.
"""
