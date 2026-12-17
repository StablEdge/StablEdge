"""Hub-side Vertex AI image provider subdomain.

Registers the Gemini image preview adapter behind
``ProviderEnum.VERTEX_AI``. The subdomain hosts the migrated core from
``vertex_ai_backend/app/gateways/vertex_image_gateway.py`` (client
factory, request builder, response parser, error mapping, adapter), and
keeps the SDK-bound code isolated so the rest of the hub stays
``google.genai``-free.

Boundaries:

- Schema is the unified ``ImageGenerationRequest`` /
  ``ImageGenerationResponse``; vendor shapes never reach the API edge.
- Credentials live in ``ProviderCredential`` (api-key vs project + ADC,
  distinguished by ``extra_config["credential_kind"]``).
- Reference images flow through ``image_urls`` (URL or ``data:`` URI);
  the adapter decodes / downloads internally before calling Vertex.
- Errors are mapped to the hub ``ErrorCodeEnum``; vendor prefixes
  (``VERTEX_AI_*``) MUST NOT leak past this subdomain.
"""
