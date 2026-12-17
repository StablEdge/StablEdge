"""Image domain provider subdomains.

Hosts image-generation / image-edit / vision adapters and provider
client factories (Azure OpenAI, Vertex AI Gemini, Volcengine Seedream,
mock, etc.). Each provider subdomain is fully isolated; cross-domain
imports from ``app.providers.llm`` / ``app.providers.video`` are
forbidden.
"""
