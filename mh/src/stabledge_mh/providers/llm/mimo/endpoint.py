"""MiMo Anthropic Messages endpoint profile.

MiMo documents an Anthropic-Messages-compatible API
(https://mimo.mi.com/docs/zh-CN/api/chat/anthropic-api):

* base URL ``https://api.xiaomimimo.com/anthropic`` → POST ``/anthropic/v1/messages``;
* ``thinking.type`` accepts only ``enabled`` / ``disabled`` (default enabled);
  historical ``thinking`` blocks are kept as-is in multi-turn history;
* ``tool_use`` / ``tool_result`` blocks follow the Anthropic wire.

Auth uses ``Authorization: Bearer <key>``, matching the catalog
``auth_style=bearer`` of the ``mimo_official`` runtime (the same key works on
the OpenAI-wire endpoints), instead of the general-messages default
``x-api-key`` that depends on per-key ``extra_config``.
"""

from __future__ import annotations

from stabledge_mh.providers.llm.general_messages.constants import AUTH_STYLE_BEARER
from stabledge_mh.providers.llm.general_messages.endpoint_profile import (
    BaseUrlSuffixRewrite,
    MessagesEndpointProfile,
)

from .constants import (
    MIMO_ANTHROPIC_BASE_PATH_SUFFIX,
    MIMO_MESSAGES_PROFILE_LABEL,
    MIMO_OPENAI_BASE_PATH_SUFFIX,
)

MIMO_MESSAGES_ENDPOINT_PROFILE = MessagesEndpointProfile(
    label=MIMO_MESSAGES_PROFILE_LABEL,
    base_url_rewrite=BaseUrlSuffixRewrite(
        from_suffix=MIMO_OPENAI_BASE_PATH_SUFFIX,
        to_suffix=MIMO_ANTHROPIC_BASE_PATH_SUFFIX,
    ),
    auth_style_override=AUTH_STYLE_BEARER,
    thinking_type_only=True,
)

__all__ = ["MIMO_MESSAGES_ENDPOINT_PROFILE"]
