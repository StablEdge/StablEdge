# Feature type for billing-side classification.
#
# This enum is **code-layer only**: it is *not* bound to a DB
# CHECK constraint and does not appear in any model_config / llm_text_usage
# column today. The LoggingOnlyImageUsageBillingRepository reads its members to
# write structured log fields whose names align with the future PG column
# planned for a later SQL convergence.
from enum import Enum


class FeatureTypeEnum(str, Enum):
    """Logical feature buckets for billing classification.

    Members map to the ``feature`` semantics of the shared token usage table
    for forward-compatible reconciliation. New buckets (video,
    audio) will be added by their corresponding feature-domain HUB slices.
    """

    IMAGE_GENERATION = "image_generation"
    IMAGE_EDIT = "image_edit"
    IMAGE_VISION = "image_vision"
    VIDEO_GENERATION = "video_generation"
    # ASR task usage rows (``multimedia_usage``, migration 117).
    AUDIO_TRANSCRIPTION = "audio_transcription"
