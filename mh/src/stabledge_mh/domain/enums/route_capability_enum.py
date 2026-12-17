# Route-level capability vocabulary for provider routing.
#
# The vocabulary lives at the route / adapter dispatch level: it answers
# "which provider can serve ``POST /v1/chat/completions``" rather than
# "which buckets does this model fit into" (the latter is
# ``CapabilityTypeEnum`` for the image domain in-memory registry).
#
# The vocabulary is **locked**:
#   - Adding a new value here means writing a new adapter, registering
#     it in ``ProviderAdapterRouter`` (or ``ImageProviderAdapterRouter``)
#     and adding a provider set in ``provider_enum.py``.
#   - Removing a value is forbidden until every consumer is migrated.
from enum import Enum


class RouteCapabilityEnum(str, Enum):
    """Route-level capability vocabulary used by provider routing tables.

    Image members align with the routes locked by ``IMAGE_*_PATH``
    constants. ``image_to_image`` is intentionally absent: figure-to-figure
    is treated as an input form of ``image_edit``, not as an independent
    capability. Video capabilities are intentionally absent from this
    round of governance.
    """

    CHAT_COMPLETIONS = "chat_completions"
    RESPONSES = "responses"
    MESSAGES = "messages"
    FILES = "files"
    IMAGE_GENERATION = "image_generation"
    IMAGE_EDIT = "image_edit"
    IMAGE_VISION = "image_vision"
