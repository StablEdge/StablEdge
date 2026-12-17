"""LLM domain provider subdomains.

Hosts text-domain provider adapters (chat completions, OpenAI Responses,
Anthropic Messages, file uploads). Image / video provider subdomains
live under ``app.providers.image`` / ``app.providers.video``; they MUST
NOT cross-import from this package.
"""
